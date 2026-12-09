import { AuthError } from '../auth/security';
import { sportForLeague } from '../../shared/sports';
import {
  asLeague,
  IMPORT_SCHEMAS,
  NFL_FINAL_WEEK,
  positionsFor,
  type League,
} from '../settlement/league';

/**
 * Who can join a pool. NFL (D23): a player played when the newest complete
 * import for a regular-season week records them as PLAYED in a game. NCAAM
 * (D33 item 5): at least five regular-season games played this season with an
 * average of 15 or more minutes in them. Older revisions of a week never
 * count once a newer one exists.
 */
const newestWeekImports = (league: League) => {
  const schema = IMPORT_SCHEMAS[league];
  return `SELECT di.id FROM data_imports di WHERE di.status='COMPLETE' AND di.schema_version='${schema}'
  AND json_extract(di.manifest_json,'$.season')=? AND json_extract(di.manifest_json,'$.week') BETWEEN 1 AND 30
  AND di.id=(SELECT newer.id FROM data_imports newer WHERE newer.status='COMPLETE' AND newer.schema_version='${schema}'
    AND json_extract(newer.manifest_json,'$.season')=json_extract(di.manifest_json,'$.season')
    AND json_extract(newer.manifest_json,'$.week')=json_extract(di.manifest_json,'$.week')
    ORDER BY newer.retrieved_at DESC,newer.id DESC LIMIT 1)`;
};

/** Players who qualify in a season: player_id, games and lastWeek. Binds the season twice. */
function playedIn(league: League) {
  const rule = sportForLeague(league).pool;
  const weeks =
    league === 'NFL' ? `AND g.week BETWEEN 1 AND ${NFL_FINAL_WEEK}` : '';
  const threshold =
    rule.season === 'CURRENT'
      ? `HAVING COUNT(DISTINCT s.game_id)>=${rule.minGames} AND AVG(COALESCE(s.minutes,0))>=${rule.minAverageMinutes}`
      : '';
  return `SELECT s.player_id,COUNT(DISTINCT s.game_id) AS games,MAX(g.week) AS lastWeek,AVG(s.minutes) AS averageMinutes FROM player_game_stats s
  JOIN games g ON g.id=s.game_id AND g.season=? AND g.season_type='REG' ${weeks}
  WHERE s.participation_status='PLAYED' AND s.import_id IN (${newestWeekImports(league)}) GROUP BY s.player_id ${threshold}`;
}

/**
 * Eligible players outside a competition's pool who qualify in `season`.
 * Binds outsidePoolBinds(league, season, competitionId).
 */
export const outsidePoolPlayed = (league: League) =>
  `SELECT p.id AS playerId,p.display_name AS name,p.position,p.team,played.games,played.lastWeek,played.averageMinutes
  FROM players p JOIN (${playedIn(league)}) played ON played.player_id=p.id
  WHERE p.league=? AND p.status<>'RELEASED' AND p.position IN (${positionsFor(
    league,
  )
    .map(() => '?')
    .join(',')})
  AND NOT EXISTS(SELECT 1 FROM competition_players cp WHERE cp.competition_id=? AND cp.player_id=p.id)`;

export const outsidePoolBinds = (
  league: League,
  season: number,
  competitionId: string,
) => [season, season, league, ...positionsFor(league), competitionId];

/** The season whose games decide eligibility: last season for the NFL (D23),
 * this season for NCAAM (D33 item 5). */
export const eligibilitySeason = (league: League, season: number) =>
  sportForLeague(league).pool.season === 'CURRENT' ? season : season - 1;

export interface PlayedPlayer {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  games: number;
  lastWeek: number;
  averageMinutes: number | null;
}

async function competitionRow(db: D1Database, competitionId: string) {
  const row = await db
    .prepare(
      `SELECT c.status,c.league,c.season,(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized,
      (SELECT COUNT(*) FROM competition_players cp WHERE cp.competition_id=c.id) AS poolSize FROM competitions c WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<{
      status: string;
      league: string;
      season: number;
      initialized: number | null;
      poolSize: number;
    }>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  return { ...row, league: asLeague(row.league) };
}

/**
 * Weeks of a season with no complete import: weeks 1-18 for the NFL, and for
 * NCAAM the gaps before the newest imported week.
 */
export async function missingWeeks(
  db: D1Database,
  season: number,
  league: League = 'NFL',
) {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT json_extract(manifest_json,'$.week') AS week FROM data_imports WHERE status='COMPLETE' AND schema_version=?
      AND json_extract(manifest_json,'$.season')=? AND json_extract(manifest_json,'$.week') BETWEEN 1 AND 30`,
    )
    .bind(IMPORT_SCHEMAS[league], season)
    .all<{ week: number }>();
  const present = new Set(results.map((r) => r.week));
  const last =
    league === 'NFL' ? NFL_FINAL_WEEK : Math.max(0, ...present.values());
  return Array.from({ length: last }, (_, i) => i + 1).filter(
    (week) => !present.has(week),
  );
}

/**
 * Draft fill candidates: eligible players outside the pool who qualify in the
 * league's eligibility season.
 */
export async function poolFillCandidates(
  db: D1Database,
  competitionId: string,
) {
  const competition = await competitionRow(db, competitionId);
  const historySeason = eligibilitySeason(
    competition.league,
    competition.season,
  );
  const [missing, players] = await Promise.all([
    missingWeeks(db, historySeason, competition.league),
    db
      .prepare(
        `${outsidePoolPlayed(competition.league)} ORDER BY p.position,played.games DESC,p.display_name,p.id`,
      )
      .bind(
        ...outsidePoolBinds(competition.league, historySeason, competitionId),
      )
      .all<PlayedPlayer>(),
  ]);
  return {
    competition,
    historySeason,
    missingWeeks: missing,
    candidates: players.results,
  };
}

/**
 * In-season proposals: eligible players outside an initialized pool who
 * qualify in the competition's current season (D23, D33 item 5). Proposals
 * add nothing; an administrator adds each one through D21.
 */
export async function additionProposals(db: D1Database, competitionId: string) {
  const competition = await competitionRow(db, competitionId);
  if (!competition.initialized)
    return { season: competition.season, proposals: [] as PlayedPlayer[] };
  const { results } = await db
    .prepare(
      `${outsidePoolPlayed(competition.league)} ORDER BY played.lastWeek DESC,played.games DESC,p.display_name,p.id LIMIT 100`,
    )
    .bind(
      ...outsidePoolBinds(
        competition.league,
        competition.season,
        competitionId,
      ),
    )
    .all<PlayedPlayer>();
  return { season: competition.season, proposals: results };
}
