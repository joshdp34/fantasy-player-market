import { AuthError } from '../auth/security';

/**
 * D23: who played in a season. A player played when the newest complete
 * import for a regular-season week records them as PLAYED in a game. Older
 * revisions of a week never count once a newer one exists.
 */
export const POSITIONS = ['QB', 'RB', 'WR', 'TE'];
export const SEASON_WEEKS = 18;

const newestWeekImports = `SELECT di.id FROM data_imports di WHERE di.status='COMPLETE' AND di.schema_version='fpm-nflverse-v1'
  AND json_extract(di.manifest_json,'$.season')=? AND json_extract(di.manifest_json,'$.week') BETWEEN 1 AND ${SEASON_WEEKS}
  AND di.id=(SELECT newer.id FROM data_imports newer WHERE newer.status='COMPLETE' AND newer.schema_version='fpm-nflverse-v1'
    AND json_extract(newer.manifest_json,'$.season')=json_extract(di.manifest_json,'$.season')
    AND json_extract(newer.manifest_json,'$.week')=json_extract(di.manifest_json,'$.week')
    ORDER BY newer.retrieved_at DESC,newer.id DESC LIMIT 1)`;

/** Players who played in a season: player_id, games and lastWeek. Binds the season twice. */
const playedIn = `SELECT s.player_id,COUNT(DISTINCT s.game_id) AS games,MAX(g.week) AS lastWeek FROM player_game_stats s
  JOIN games g ON g.id=s.game_id AND g.season=? AND g.season_type='REG' AND g.week BETWEEN 1 AND ${SEASON_WEEKS}
  WHERE s.participation_status='PLAYED' AND s.import_id IN (${newestWeekImports}) GROUP BY s.player_id`;

/**
 * Eligible players outside a competition's pool who played in `season`.
 * Binds: season, season, league, ...POSITIONS, competitionId.
 */
export const outsidePoolPlayed = `SELECT p.id AS playerId,p.display_name AS name,p.position,p.team,played.games,played.lastWeek
  FROM players p JOIN (${playedIn}) played ON played.player_id=p.id
  WHERE p.league=? AND p.status<>'RELEASED' AND p.position IN (${POSITIONS.map(() => '?').join(',')})
  AND NOT EXISTS(SELECT 1 FROM competition_players cp WHERE cp.competition_id=? AND cp.player_id=p.id)`;

export const outsidePoolBinds = (
  season: number,
  league: string,
  competitionId: string,
) => [season, season, league, ...POSITIONS, competitionId];

export interface PlayedPlayer {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  games: number;
  lastWeek: number;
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
  return row;
}

/** Weeks 1-18 of a season that have no complete import. */
export async function missingWeeks(db: D1Database, season: number) {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT json_extract(manifest_json,'$.week') AS week FROM data_imports WHERE status='COMPLETE' AND schema_version='fpm-nflverse-v1'
      AND json_extract(manifest_json,'$.season')=? AND json_extract(manifest_json,'$.week') BETWEEN 1 AND ${SEASON_WEEKS}`,
    )
    .bind(season)
    .all<{ week: number }>();
  const present = new Set(results.map((r) => r.week));
  return Array.from({ length: SEASON_WEEKS }, (_, i) => i + 1).filter(
    (week) => !present.has(week),
  );
}

/**
 * D23 draft fill candidates: eligible players outside the pool who played in
 * the season before the competition's first season.
 */
export async function poolFillCandidates(
  db: D1Database,
  competitionId: string,
) {
  const competition = await competitionRow(db, competitionId);
  const historySeason = competition.season - 1;
  const [missing, players] = await Promise.all([
    missingWeeks(db, historySeason),
    db
      .prepare(
        `${outsidePoolPlayed} ORDER BY p.position,played.games DESC,p.display_name,p.id`,
      )
      .bind(
        ...outsidePoolBinds(historySeason, competition.league, competitionId),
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
 * D23 in-season proposals: eligible players outside an initialized pool who
 * played in the competition's current season. Proposals add nothing; an
 * administrator adds each one through D21.
 */
export async function additionProposals(db: D1Database, competitionId: string) {
  const competition = await competitionRow(db, competitionId);
  if (!competition.initialized)
    return { season: competition.season, proposals: [] as PlayedPlayer[] };
  const { results } = await db
    .prepare(
      `${outsidePoolPlayed} ORDER BY played.lastWeek DESC,played.games DESC,p.display_name,p.id LIMIT 100`,
    )
    .bind(
      ...outsidePoolBinds(
        competition.season,
        competition.league,
        competitionId,
      ),
    )
    .all<PlayedPlayer>();
  return { season: competition.season, proposals: results };
}
