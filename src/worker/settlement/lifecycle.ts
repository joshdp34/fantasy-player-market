import { AuthError } from '../auth/security';
import { latestSchedule, scheduleExpiry, weekSchedule } from './schedule';
import type { League } from './league';

export async function refreshMarketDeadline(
  db: D1Database,
  competitionId: string,
) {
  const row = await db
    .prepare(
      `SELECT c.league,p.season,p.id,p.week,p.status,p.closes_at,p.schedule_expires_at FROM competitions c JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id WHERE c.id=? AND c.status='ACTIVE'`,
    )
    .bind(competitionId)
    .first<{
      league: League;
      season: number;
      id: string;
      week: number;
      status: string;
      closes_at: number;
      schedule_expires_at: number | null;
    }>();
  if (!row || !['DRAFT', 'OPEN', 'PAUSED'].includes(row.status)) return;
  const now = Date.now();
  // An elapsed deadline is enforced before any reschedule is considered.
  if (row.closes_at <= now) {
    await db
      .prepare(
        "UPDATE market_periods SET status='LOCKED' WHERE id=? AND status IN ('DRAFT','OPEN','PAUSED') AND closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)",
      )
      .bind(row.id)
      .run();
    return;
  }
  try {
    const schedule = await latestSchedule(db, row.season, row.league);
    const week = weekSchedule(schedule.data, row.week);
    const cutoff = Math.min(row.closes_at, week.cutoff); // Tightening is safe; later moves need explicit approval.
    const expires = scheduleExpiry(schedule.data, cutoff);
    const unsafe = week.games.some((g) => g.status !== 'SCHEDULED');
    await db.batch([
      db
        .prepare(
          `UPDATE market_periods SET closes_at=MIN(closes_at,?),schedule_expires_at=?,status=CASE
        WHEN MIN(closes_at,?)<=CAST(unixepoch('subsec')*1000 AS INTEGER) OR ?=1 THEN 'LOCKED'
        WHEN ?<=CAST(unixepoch('subsec')*1000 AS INTEGER) AND status='OPEN' THEN 'PAUSED' ELSE status END
        WHERE id=? AND status IN ('DRAFT','OPEN','PAUSED')`,
        )
        .bind(cutoff, expires, cutoff, Number(unsafe), expires, row.id),
      db
        .prepare(
          `INSERT INTO audit_logs(id,competition_id,action,reason,details_json) SELECT ?,?,'SCHEDULE_REFRESHED','Imported schedule applied',? WHERE ?<>? OR ?=1`,
        )
        .bind(
          crypto.randomUUID(),
          competitionId,
          JSON.stringify({
            periodId: row.id,
            scheduleId: schedule.id,
            cutoff,
            expires,
          }),
          row.closes_at,
          cutoff,
          Number(unsafe),
        ),
    ]);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    // Missing or disrupted schedules stop trading; they cannot reopen a period.
    await db
      .prepare(
        "UPDATE market_periods SET status='PAUSED',schedule_expires_at=0 WHERE id=? AND status IN ('DRAFT','OPEN')",
      )
      .bind(row.id)
      .run();
  }
}

export async function changeMarketState(
  db: D1Database,
  competitionId: string,
  actor: string,
  action: 'pause' | 'resume',
  reason: string,
) {
  await refreshMarketDeadline(db, competitionId);
  const row = await db
    .prepare(
      `SELECT c.league,p.* FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id WHERE c.id=? AND c.status='ACTIVE'`,
    )
    .bind(competitionId)
    .first<{
      league: League;
      id: string;
      season: number;
      week: number;
      status: string;
      closes_at: number;
      not_before: number | null;
    }>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Current market not found.');
  if (
    row.closes_at <= Date.now() ||
    !['DRAFT', 'OPEN', 'PAUSED'].includes(row.status)
  )
    throw new AuthError(
      409,
      'MARKET_LOCKED',
      'Pause and resume are available only before the enforced cutoff.',
    );
  if (action === 'pause' && row.status === 'PAUSED')
    return { status: 'PAUSED' };
  if (action === 'resume' && row.status !== 'PAUSED')
    throw new AuthError(
      409,
      'MARKET_NOT_PAUSED',
      'Only a paused market can resume.',
    );
  let target = 'PAUSED',
    expires: number | null = null,
    scheduleId: string | null = null,
    cutoff = row.closes_at;
  if (action === 'resume') {
    if (row.closes_at <= Date.now()) target = 'LOCKED';
    else {
      const schedule = await latestSchedule(db, row.season, row.league),
        week = weekSchedule(schedule.data, row.week);
      cutoff = Math.min(cutoff, week.cutoff);
      expires = scheduleExpiry(
        schedule.data,
        Math.min(row.closes_at, week.cutoff),
      );
      scheduleId = schedule.id;
      if (
        week.games.some((g) => g.status !== 'SCHEDULED') ||
        week.cutoff <= Date.now() ||
        expires <= Date.now() ||
        (row.not_before ?? 0) > Date.now()
      )
        throw new AuthError(
          409,
          'RESUME_UNSAFE',
          'Resume requires a fresh schedule, no game results, and a future cutoff.',
        );
      target = 'OPEN';
    }
  }
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')
      AND EXISTS(SELECT 1 FROM market_periods p JOIN competitions c ON c.current_period_id=p.id AND c.id=p.competition_id WHERE p.id=? AND p.status=? AND c.status='ACTIVE' AND p.closes_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND (?<>'OPEN' OR (?>CAST(unixepoch('subsec')*1000 AS INTEGER) AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER)
        AND ?=(SELECT id FROM schedule_snapshots WHERE league=? AND season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1))) THEN 1 ELSE 0 END)`,
      )
      .bind(
        id,
        actor,
        row.id,
        row.status,
        target,
        cutoff,
        expires,
        scheduleId,
        row.league,
        row.season,
      ),
    db
      .prepare(
        'UPDATE market_periods SET status=?,closes_at=MIN(closes_at,?),schedule_expires_at=COALESCE(?,schedule_expires_at) WHERE id=?',
      )
      .bind(target, cutoff, expires, row.id),
    db
      .prepare(
        "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'MARKET_STATE_CHANGED',?,?)",
      )
      .bind(
        crypto.randomUUID(),
        competitionId,
        actor,
        reason,
        JSON.stringify({ periodId: row.id, from: row.status, to: target }),
      ),
    db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(id),
  ]);
  return { status: target };
}
