import { AuthError } from '../auth/security';
import { latestSchedule, scheduleExpiry, weekSchedule } from './schedule';
import { asLeague, positionsFor } from './league';

interface CompetitionRow {
  status: string;
  league: string;
  finalWeek: number;
  continuous: number;
  season: number;
  initialized: number | null;
  periodId: string | null;
  periodSeason: number | null;
  week: number | null;
  periodStatus: string | null;
  closesAt: number | null;
  priceVersionPeriodId: string | null;
}

/**
 * Administrator read for the market screens. It reports whether the
 * competition is in the offseason and, if so, whether the next season can
 * open now. openNextSeason repeats every check inside its own transaction;
 * this read only explains what an administrator would see.
 */
export async function marketOverview(db: D1Database, competitionId: string) {
  const row = await db
    .prepare(
      `SELECT c.status,c.league,c.final_week AS finalWeek,c.continuous,c.season,(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized,
      p.id AS periodId,p.season AS periodSeason,p.week,p.status AS periodStatus,p.closes_at AS closesAt,v.market_period_id AS priceVersionPeriodId
      FROM competitions c LEFT JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
      LEFT JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED' WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<CompetitionRow>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  const offseason =
    row.continuous === 1 &&
    row.status === 'ACTIVE' &&
    row.periodStatus === 'COMPLETED' &&
    row.week === 18 &&
    row.periodSeason === row.season &&
    row.priceVersionPeriodId === row.periodId;
  return {
    competition: {
      status: row.status,
      league: row.league,
      finalWeek: row.finalWeek,
      continuous: row.continuous === 1,
      season: row.season,
      initialized: row.initialized === 1,
    },
    period: row.periodId
      ? {
          id: row.periodId,
          season: row.periodSeason,
          week: row.week,
          status: row.periodStatus,
          closesAt: row.closesAt,
        }
      : null,
    offseason,
    canAddPlayers: row.status === 'ACTIVE' && row.initialized === 1,
    nextSeason: offseason ? await readiness(db, row.season + 1) : null,
  };
}

async function readiness(db: D1Database, season: number) {
  try {
    const schedule = await latestSchedule(db, season),
      week = weekSchedule(schedule.data, 1),
      expires = scheduleExpiry(schedule.data, week.cutoff),
      now = Date.now(),
      base = {
        season,
        cutoff: week.cutoff,
        scheduleRetrievedAt: Date.parse(schedule.data.retrievedAt),
      };
    if (week.cutoff <= now)
      return {
        ...base,
        ready: false,
        code: 'CUTOFF_PASSED',
        message: 'The week-1 cutoff has already passed.',
      };
    if (week.games.some((g) => g.status !== 'SCHEDULED'))
      return {
        ...base,
        ready: false,
        code: 'GAMES_UNDERWAY',
        message: 'A week-1 game is no longer listed as scheduled.',
      };
    if (expires <= now)
      return {
        ...base,
        ready: false,
        code: 'SCHEDULE_STALE',
        message: 'The schedule needs a fresh import before the season opens.',
      };
    return { ...base, ready: true, code: null, message: null };
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    return {
      season,
      cutoff: null,
      scheduleRetrievedAt: null,
      ready: false,
      code: error.code,
      message:
        error.code === 'SCHEDULE_REQUIRED'
          ? `Import the complete ${season} schedule before opening the season.`
          : error.message,
    };
  }
}

/**
 * Lists the competition's D21 additions and, when a search is given, imported
 * players who could be added. Candidates exclude players already in the pool.
 */
export async function marketPlayers(
  db: D1Database,
  competitionId: string,
  search: string,
) {
  const competition = await db
    .prepare('SELECT league FROM competitions WHERE id=?')
    .bind(competitionId)
    .first<{ league: string }>();
  if (!competition)
    throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  const term = search.trim();
  const [additions, candidates] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT pa.player_id AS playerId,a.display_name AS name,pa.position,a.team,pa.requested_at AS requestedAt,pa.reason,
        pa.entry_season AS entrySeason,pa.entry_week AS entryWeek,CASE WHEN pa.entry_period_id IS NULL THEN 'PENDING' ELSE 'ENTERED' END AS status
        FROM player_additions pa JOIN players a ON a.id=pa.player_id WHERE pa.competition_id=? ORDER BY pa.requested_at DESC,pa.player_id`,
      )
      .bind(competitionId),
    db
      .prepare(
        `SELECT a.id AS playerId,a.display_name AS name,a.position,a.team FROM players a
        WHERE ?<>'' AND a.league=? AND a.status<>'RELEASED' AND a.position IN (${positionsFor(
          asLeague(competition.league),
        )
          .map(() => '?')
          .join(',')})
        AND (a.display_name LIKE ? ESCAPE '\\' OR a.id LIKE ? ESCAPE '\\')
        AND NOT EXISTS(SELECT 1 FROM competition_players cp WHERE cp.competition_id=? AND cp.player_id=a.id)
        ORDER BY a.display_name,a.id LIMIT 20`,
      )
      .bind(
        term,
        competition.league,
        ...positionsFor(asLeague(competition.league)),
        `%${escapeLike(term)}%`,
        `%${escapeLike(term)}%`,
        competitionId,
      ),
  ]);
  return {
    additions: additions!.results,
    candidates: candidates!.results,
  };
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
