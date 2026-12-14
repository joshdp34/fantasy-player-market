import { z } from 'zod';
import { AuthError, hash } from '../auth/security';
import { isMonday, scoringWeek } from '../../shared/scoring-week';
import { refreshMarketDeadline } from './lifecycle';

const gameStatus = z.enum([
  'SCHEDULED',
  'IN_PROGRESS',
  'FINAL',
  'POSTPONED',
  'CANCELLED',
  'UNKNOWN',
]);
const scheduleGame = {
  id: z.string().min(1).max(100),
  homeTeam: z.string().min(1).max(20),
  awayTeam: z.string().min(1).max(20),
  kickoffAt: z.iso.datetime().nullable(),
  status: gameStatus,
};

/** NFL: one game per team per week. Snapshots stored before D33 have no league. */
export const nflScheduleSchema = z
  .strictObject({
    league: z.literal('NFL').optional(),
    season: z.number().int().min(1999).max(2100),
    retrievedAt: z.iso.datetime(),
    source: z.url().refine((value) => value.startsWith('https://')),
    complete: z.literal(true),
    games: z
      .array(
        z.strictObject({
          ...scheduleGame,
          week: z.number().int().min(1).max(18),
        }),
      )
      .min(1)
      .max(300),
  })
  .superRefine((data, ctx) => {
    if (new Set(data.games.map((g) => g.id)).size !== data.games.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate games' });
    for (const week of new Set(data.games.map((g) => g.week))) {
      const teams = data.games
        .filter((g) => g.week === week)
        .flatMap((g) => [g.homeTeam, g.awayTeam]);
      if (new Set(teams).size !== teams.length)
        ctx.addIssue({
          code: 'custom',
          message: 'A team has multiple games in a week',
        });
    }
  });

/**
 * NCAAM (D33): every Division I game, several per team per week. Weeks run
 * Monday through Sunday in America/Chicago from `weekOneStartsOn`, and a game
 * with a tip-off must sit in that tip-off's week. `kind` marks conference
 * tournament and postseason games, which produce no observations.
 */
export const ncaamScheduleSchema = z
  .strictObject({
    league: z.literal('NCAAM'),
    season: z.number().int().min(2000).max(2100),
    retrievedAt: z.iso.datetime(),
    source: z.url().refine((value) => value.startsWith('https://')),
    complete: z.literal(true),
    weekOneStartsOn: z.iso.date().refine(isMonday, 'Week 1 starts on a Monday'),
    /** Display names for the schedule's teams, stored in team_names. */
    teams: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(20),
          name: z.string().trim().min(1).max(80),
          abbreviation: z.string().trim().min(1).max(12).nullable(),
        }),
      )
      .max(2000)
      .optional(),
    games: z
      .array(
        z.strictObject({
          ...scheduleGame,
          week: z.number().int().min(1).max(30),
          kind: z.enum(['REGULAR', 'CONFERENCE_TOURNAMENT', 'POSTSEASON']),
        }),
      )
      .min(1)
      .max(8000),
  })
  .superRefine((data, ctx) => {
    if (new Set(data.games.map((g) => g.id)).size !== data.games.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate games' });
    if (
      data.teams &&
      new Set(data.teams.map((t) => t.id)).size !== data.teams.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate teams' });
    for (const game of data.games) {
      if (game.homeTeam === game.awayTeam)
        ctx.addIssue({
          code: 'custom',
          message: `Game ${game.id} teams must differ`,
        });
      if (
        game.kickoffAt !== null &&
        scoringWeek(game.kickoffAt, data.weekOneStartsOn) !== game.week
      )
        ctx.addIssue({
          code: 'custom',
          message: `Game ${game.id} is outside its scoring week`,
        });
    }
  });

export const scheduleSchema = z.union([nflScheduleSchema, ncaamScheduleSchema]);
type ScheduleGame = z.infer<typeof nflScheduleSchema>['games'][number] & {
  kind?: z.infer<typeof ncaamScheduleSchema>['games'][number]['kind'];
};
export type Schedule = Omit<
  z.infer<typeof nflScheduleSchema>,
  'league' | 'games'
> & {
  league?: 'NFL' | 'NCAAM';
  weekOneStartsOn?: string;
  games: ScheduleGame[];
};
export type ScheduleLeague = 'NFL' | 'NCAAM';
/** The largest stored schedule body; hosted D1 limits a value to 2 MB. */
export const MAX_SCHEDULE_BYTES = 1_900_000;
export async function storeSchedule(db: D1Database, input: unknown) {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success)
    throw new AuthError(
      400,
      'INVALID_SCHEDULE',
      'Provide a complete regular-season schedule with unique game and team assignments.',
    );
  // Team names are a display projection, not calendar evidence, so they stay
  // out of the snapshot body and its ID.
  const { teams, ...rest } = parsed.data as Schedule & {
    teams?: { id: string; name: string; abbreviation: string | null }[];
  };
  const data = rest as Schedule;
  const league: ScheduleLeague = data.league ?? 'NFL';
  if (Date.parse(data.retrievedAt) > Date.now() + 30000)
    throw new AuthError(
      400,
      'INVALID_SCHEDULE',
      'Schedule retrieval time is in the future.',
    );
  data.games.sort((a, b) => a.week - b.week || a.id.localeCompare(b.id));
  const body = JSON.stringify(data),
    id = await hash(body);
  if (new TextEncoder().encode(body).byteLength > MAX_SCHEDULE_BYTES)
    throw new AuthError(
      413,
      'SCHEDULE_TOO_LARGE',
      'The schedule is larger than one stored value allows.',
    );
  // NCAAM (D33): only timed regular-season games that will be played set a
  // week's cutoff. A postponed, canceled or untimed game does not pause the
  // week, unlike the NFL, and tournament games never count.
  const counted = JSON.stringify({
    games: league === 'NCAAM' ? data.games.filter(countsForWeek) : data.games,
  });
  const deadline = `MIN(closes_at,COALESCE((SELECT MIN(CAST(unixepoch(json_extract(g.value,'$.kickoffAt'),'subsec')*1000 AS INTEGER)) FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week),closes_at))`;
  await db.batch([
    db
      .prepare(
        'INSERT INTO schedule_snapshots(id,league,season,retrieved_at,body_json) SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM schedule_snapshots WHERE id=?)',
      )
      .bind(id, league, data.season, Date.parse(data.retrievedAt), body, id),
    // Apply earlier cutoffs in the same transaction as the calendar revision.
    // A trade can see either complete state, never the old cutoff with the new calendar.
    // A period with player locks (D35) is refreshed after this batch instead.
    db
      .prepare(
        `UPDATE market_periods SET closes_at=${deadline},status=CASE
      WHEN ${deadline}<=CAST(unixepoch('subsec')*1000 AS INTEGER) OR EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week AND json_extract(g.value,'$.status') IN ('FINAL','IN_PROGRESS')) THEN 'LOCKED'
      WHEN NOT EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week)
        OR EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week AND (json_extract(g.value,'$.kickoffAt') IS NULL OR json_extract(g.value,'$.status') IN ('UNKNOWN','POSTPONED','CANCELLED'))) THEN 'PAUSED'
      ELSE status END
      WHERE season=? AND status IN ('DRAFT','OPEN','PAUSED') AND player_locks_at IS NULL AND id IN (SELECT current_period_id FROM competitions WHERE status='ACTIVE' AND league=?)
      AND ?=(SELECT id FROM schedule_snapshots WHERE league=? AND season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1)`,
      )
      .bind(
        counted,
        counted,
        counted,
        counted,
        counted,
        data.season,
        league,
        id,
        league,
        data.season,
      ),
    ...(teams?.length
      ? [
          db
            .prepare(
              `INSERT INTO team_names(league,team_id,name,abbreviation,updated_at)
              SELECT ?,json_extract(t.value,'$.id'),json_extract(t.value,'$.name'),json_extract(t.value,'$.abbreviation'),? FROM json_each(?) t WHERE true
              ON CONFLICT(league,team_id) DO UPDATE SET name=excluded.name,abbreviation=excluded.abbreviation,updated_at=excluded.updated_at`,
            )
            .bind(league, Date.now(), JSON.stringify(teams)),
        ]
      : []),
  ]);
  // D35: periods with player locks take the new calendar through the same
  // refresh as the market job. A failure is retried by the next job.
  const { results: locked } = await db
    .prepare(
      `SELECT c.id FROM competitions c JOIN market_periods p ON p.id=c.current_period_id
      WHERE c.status='ACTIVE' AND c.league=? AND p.season=? AND p.player_locks_at IS NOT NULL`,
    )
    .bind(league, data.season)
    .all<{ id: string }>();
  for (const c of locked)
    await refreshMarketDeadline(db, c.id).catch(() => null);
  return { id };
}
export async function latestSchedule(
  db: D1Database,
  season: number,
  league: ScheduleLeague = 'NFL',
) {
  const row = await db
    .prepare(
      'SELECT id,body_json FROM schedule_snapshots WHERE league=? AND season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1',
    )
    .bind(league, season)
    .first<{ id: string; body_json: string }>();
  if (!row)
    throw new AuthError(
      409,
      'SCHEDULE_REQUIRED',
      'Upload a complete season schedule before opening a market.',
    );
  return {
    id: row.id,
    data: scheduleSchema.parse(JSON.parse(row.body_json)) as Schedule,
  };
}
/** An NCAAM game that sets its week's cutoff and needs final evidence. */
function countsForWeek(game: Schedule['games'][number]) {
  return (
    (game.kind ?? 'REGULAR') === 'REGULAR' &&
    game.kickoffAt !== null &&
    !['UNKNOWN', 'CANCELLED', 'POSTPONED'].includes(game.status)
  );
}
/** The last week with a regular-season game. */
export function lastRegularWeek(schedule: Schedule) {
  return Math.max(
    0,
    ...schedule.games
      .filter((g) => (g.kind ?? 'REGULAR') === 'REGULAR')
      .map((g) => g.week),
  );
}
/**
 * A week's games and cutoff. For the NFL every game counts and an unresolved
 * game stops trading. For NCAAM only the games that set the cutoff are
 * returned; postponed games produce no observation (D33).
 */
export function weekSchedule(schedule: Schedule, week: number) {
  const games = schedule.games.filter(
    (g) => g.week === week && (schedule.league !== 'NCAAM' || countsForWeek(g)),
  );
  if (
    !games.length ||
    games.some(
      (g) =>
        g.kickoffAt === null ||
        ['UNKNOWN', 'CANCELLED', 'POSTPONED'].includes(g.status),
    )
  )
    throw new AuthError(
      409,
      'SCHEDULE_UNRESOLVED',
      'The week has missing, postponed or canceled game details. Trading stays closed.',
    );
  return {
    games,
    cutoff: Math.min(...games.map((g) => Date.parse(g.kickoffAt!))),
  };
}
/**
 * D35: when each team's players lock in a week, and when the week closes. A
 * team locks at its first game of the week and the week closes at its last
 * game. An NFL game without a confirmed time locks its teams at once. NCAAM
 * uses the games that count for the week, so a postponed game locks nobody.
 */
export function weekLocks(schedule: Schedule, week: number, now: number) {
  const games = schedule.games.filter(
    (g) => g.week === week && (schedule.league !== 'NCAAM' || countsForWeek(g)),
  );
  const teams: Record<string, number> = {},
    starts: number[] = [];
  for (const game of games) {
    const resolved =
      game.kickoffAt !== null &&
      !['UNKNOWN', 'CANCELLED', 'POSTPONED'].includes(game.status);
    const at = resolved ? Date.parse(game.kickoffAt!) : now;
    if (resolved) starts.push(at);
    for (const team of [game.homeTeam, game.awayTeam])
      teams[team] = Math.min(teams[team] ?? Infinity, at);
  }
  if (!starts.length)
    throw new AuthError(
      409,
      'SCHEDULE_UNRESOLVED',
      'The week has no scheduled games. Trading stays closed.',
    );
  const closesAt = Math.max(...starts);
  const upcoming = Object.values(teams).filter((at) => at > now);
  return {
    teams,
    closesAt,
    /** The next lock, which decides how fresh the schedule must be. */
    nextLock: upcoming.length ? Math.min(...upcoming) : closesAt,
  };
}
export function scheduleExpiry(schedule: Schedule, cutoff: number) {
  const retrieved = Date.parse(schedule.retrievedAt);
  // The basketball schedule file changes once a day and is fetched every six
  // hours, so a snapshot stays usable for a day and a half.
  if (schedule.league === 'NCAAM') return retrieved + 36 * 3600000;
  return Math.min(
    retrieved + 12 * 3600000,
    Math.max(retrieved + 30 * 60000, cutoff - 6 * 3600000 + 30 * 60000),
  );
}
export async function scheduleDue(
  db: D1Database,
  season: number,
  now = Date.now(),
  league: ScheduleLeague = 'NFL',
) {
  try {
    const { data } = await latestSchedule(db, season, league);
    const next =
      data.games
        .map((g) => (g.kickoffAt ? Date.parse(g.kickoffAt) : Infinity))
        .filter((time) => time > now)
        .sort((a, b) => a - b)[0] ?? Infinity;
    // The NFL rechecks every 15 minutes in the six hours before a kickoff.
    // The basketball schedule file changes once a day, so six hours is enough.
    const near = league === 'NFL' && next - now <= 6 * 3600000;
    return {
      due:
        now - Date.parse(data.retrievedAt) >= (near ? 15 * 60000 : 6 * 3600000),
    };
  } catch (error) {
    if (error instanceof AuthError && error.code === 'SCHEDULE_REQUIRED')
      return { due: true };
    throw error;
  }
}
/**
 * When a settled week can be published: Tuesday for the NFL (D14), and at
 * once for NCAAM, whose settlement already requires every game final (D33).
 */
export function publicationTime(schedule: Schedule, cutoff: number) {
  return schedule.league === 'NCAAM' ? cutoff : followingTuesday(cutoff);
}
/** Tuesday midnight in Chicago is Tuesday 06:00 UTC in winter, 05:00 in summer.
 * Search calendar days using Intl so the schedule never relies on a fixed UTC offset. */
export function followingTuesday(cutoff: number) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  for (
    let hour = Math.floor(cutoff / 3600000) * 3600000 + 3600000;
    hour <= cutoff + 8 * 86400000;
    hour += 3600000
  ) {
    const parts = format.formatToParts(hour);
    if (
      parts.find((p) => p.type === 'weekday')?.value === 'Tue' &&
      parts.find((p) => p.type === 'hour')?.value === '00'
    )
      return hour;
  }
  throw new Error('Tuesday boundary unavailable');
}
