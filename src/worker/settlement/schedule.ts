import { z } from 'zod';
import { AuthError, hash } from '../auth/security';

export const scheduleSchema = z
  .strictObject({
    season: z.number().int().min(1999).max(2100),
    retrievedAt: z.iso.datetime(),
    source: z.url().refine((value) => value.startsWith('https://')),
    complete: z.literal(true),
    games: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(100),
          week: z.number().int().min(1).max(18),
          homeTeam: z.string().min(1).max(20),
          awayTeam: z.string().min(1).max(20),
          kickoffAt: z.iso.datetime().nullable(),
          status: z.enum([
            'SCHEDULED',
            'IN_PROGRESS',
            'FINAL',
            'POSTPONED',
            'CANCELLED',
            'UNKNOWN',
          ]),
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
export type Schedule = z.infer<typeof scheduleSchema>;
export async function storeSchedule(db: D1Database, input: unknown) {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success)
    throw new AuthError(
      400,
      'INVALID_SCHEDULE',
      'Provide a complete regular-season schedule with unique game and team assignments.',
    );
  const data = parsed.data;
  if (Date.parse(data.retrievedAt) > Date.now() + 30000)
    throw new AuthError(
      400,
      'INVALID_SCHEDULE',
      'Schedule retrieval time is in the future.',
    );
  data.games.sort((a, b) => a.week - b.week || a.id.localeCompare(b.id));
  const body = JSON.stringify(data),
    id = await hash(body);
  const deadline = `MIN(closes_at,COALESCE((SELECT MIN(CAST(unixepoch(json_extract(g.value,'$.kickoffAt'),'subsec')*1000 AS INTEGER)) FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week),closes_at))`;
  await db.batch([
    db
      .prepare(
        'INSERT INTO schedule_snapshots(id,season,retrieved_at,body_json) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM schedule_snapshots WHERE id=?)',
      )
      .bind(id, data.season, Date.parse(data.retrievedAt), body, id),
    // Apply earlier cutoffs in the same transaction as the calendar revision.
    // A trade can see either complete state, never the old cutoff with the new calendar.
    db
      .prepare(
        `UPDATE market_periods SET closes_at=${deadline},status=CASE
      WHEN ${deadline}<=CAST(unixepoch('subsec')*1000 AS INTEGER) OR EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week AND json_extract(g.value,'$.status') IN ('FINAL','IN_PROGRESS')) THEN 'LOCKED'
      WHEN NOT EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week)
        OR EXISTS(SELECT 1 FROM json_each(?,'$.games') g WHERE json_extract(g.value,'$.week')=market_periods.week AND (json_extract(g.value,'$.kickoffAt') IS NULL OR json_extract(g.value,'$.status') IN ('UNKNOWN','POSTPONED','CANCELLED'))) THEN 'PAUSED'
      ELSE status END
      WHERE season=? AND status IN ('DRAFT','OPEN','PAUSED') AND id IN (SELECT current_period_id FROM competitions WHERE status='ACTIVE')
      AND ?=(SELECT id FROM schedule_snapshots WHERE season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1)`,
      )
      .bind(body, body, body, body, body, data.season, id, data.season),
  ]);
  return { id };
}
export async function latestSchedule(db: D1Database, season: number) {
  const row = await db
    .prepare(
      'SELECT id,body_json FROM schedule_snapshots WHERE season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1',
    )
    .bind(season)
    .first<{ id: string; body_json: string }>();
  if (!row)
    throw new AuthError(
      409,
      'SCHEDULE_REQUIRED',
      'Upload a complete season schedule before opening a market.',
    );
  return { id: row.id, data: scheduleSchema.parse(JSON.parse(row.body_json)) };
}
export function weekSchedule(schedule: Schedule, week: number) {
  const games = schedule.games.filter((g) => g.week === week);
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
export function scheduleExpiry(schedule: Schedule, cutoff: number) {
  const retrieved = Date.parse(schedule.retrievedAt);
  return Math.min(
    retrieved + 12 * 3600000,
    Math.max(retrieved + 30 * 60000, cutoff - 6 * 3600000 + 30 * 60000),
  );
}
export async function scheduleDue(
  db: D1Database,
  season: number,
  now = Date.now(),
) {
  try {
    const { data } = await latestSchedule(db, season);
    const next =
      data.games
        .map((g) => (g.kickoffAt ? Date.parse(g.kickoffAt) : Infinity))
        .filter((time) => time > now)
        .sort((a, b) => a - b)[0] ?? Infinity;
    return {
      due:
        now - Date.parse(data.retrievedAt) >=
        (next - now <= 6 * 3600000 ? 15 * 60000 : 6 * 3600000),
    };
  } catch (error) {
    if (error instanceof AuthError && error.code === 'SCHEDULE_REQUIRED')
      return { due: true };
    throw error;
  }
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
