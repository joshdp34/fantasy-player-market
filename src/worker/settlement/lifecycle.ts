import { AuthError } from '../auth/security';
import { latestSchedule, scheduleExpiry, weekLocks } from './schedule';
import type { League } from './league';

/** Each competition player's lock for a period: his team's lock (D35), or
 * the period's close when his team has no game that week. */
const playerLocksSql = `SELECT cp.player_id,MIN(COALESCE(t.value,?),?) AS locks_at FROM competition_players cp
  JOIN players a ON a.id=cp.player_id LEFT JOIN json_each(?) t ON t.key=a.team WHERE cp.competition_id=?`;

/**
 * Applies the latest schedule to the current period. The first refresh of a
 * period sets every player's lock (D35): it moves the close from the week's
 * first game to its last and reopens a week that locked at its first game.
 * Later refreshes only move locks and the close earlier.
 */
export async function refreshMarketDeadline(
  db: D1Database,
  competitionId: string,
) {
  const row = await db
    .prepare(
      `SELECT c.league,p.season,p.id,p.week,p.status,p.closes_at,p.player_locks_at,
        EXISTS(SELECT 1 FROM settlement_runs r WHERE r.market_period_id=p.id) AS settling
      FROM competitions c JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id WHERE c.id=? AND c.status='ACTIVE'`,
    )
    .bind(competitionId)
    .first<{
      league: League;
      season: number;
      id: string;
      week: number;
      status: string;
      closes_at: number;
      player_locks_at: number | null;
      settling: number;
    }>();
  if (!row) return;
  const initial =
    row.player_locks_at === null &&
    !row.settling &&
    ['DRAFT', 'OPEN', 'PAUSED', 'LOCKED'].includes(row.status);
  if (!initial && !['DRAFT', 'OPEN', 'PAUSED'].includes(row.status)) return;
  const now = Date.now();
  // An elapsed deadline is enforced before any reschedule is considered.
  if (!initial && row.closes_at <= now) {
    await db
      .prepare(
        "UPDATE market_periods SET status='LOCKED' WHERE id=? AND status IN ('DRAFT','OPEN','PAUSED') AND closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)",
      )
      .bind(row.id)
      .run();
    return;
  }
  let schedule: Awaited<ReturnType<typeof latestSchedule>>,
    locks: ReturnType<typeof weekLocks>;
  try {
    schedule = await latestSchedule(db, row.season, row.league);
    locks = weekLocks(schedule.data, row.week, now);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    // Missing or disrupted schedules stop trading; they cannot reopen a period.
    await db
      .prepare(
        "UPDATE market_periods SET status='PAUSED',schedule_expires_at=0 WHERE id=? AND status IN ('DRAFT','OPEN')",
      )
      .bind(row.id)
      .run();
    return;
  }
  const closesAt = initial
    ? locks.closesAt
    : Math.min(row.closes_at, locks.closesAt);
  const expires = scheduleExpiry(
    schedule.data,
    Math.min(closesAt, locks.nextLock),
  );
  const teams = JSON.stringify(locks.teams);
  // D38: a week paused because its schedule went stale or could not be read
  // reopens once a fresh schedule arrives. A pause an administrator chose
  // stays until an administrator resumes it.
  const resumable = `status='PAUSED' AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER) AND COALESCE(not_before,0)<=CAST(unixepoch('subsec')*1000 AS INTEGER)
    AND COALESCE((SELECT json_extract(a.details_json,'$.to') FROM audit_logs a WHERE a.competition_id=market_periods.competition_id AND a.action='MARKET_STATE_CHANGED'
      AND json_extract(a.details_json,'$.periodId')=market_periods.id ORDER BY a.rowid DESC LIMIT 1),'')<>'PAUSED'`;
  const resumeAudit = db
    .prepare(
      `INSERT INTO audit_logs(id,competition_id,action,reason,details_json)
      SELECT ?,?,'MARKET_STATE_CHANGED','Resumed automatically after a fresh schedule (D38)',? FROM market_periods
      WHERE id=? AND ${resumable} AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER)`,
    )
    .bind(
      crypto.randomUUID(),
      competitionId,
      JSON.stringify({ periodId: row.id, from: 'PAUSED', to: 'OPEN' }),
      row.id,
      expires,
      closesAt,
    );
  const audit = (action: string, reason: string, when: string) =>
    db
      .prepare(
        `INSERT INTO audit_logs(id,competition_id,action,reason,details_json) SELECT ?,?,?,?,? WHERE ${when}`,
      )
      .bind(
        crypto.randomUUID(),
        competitionId,
        action,
        reason,
        JSON.stringify({
          periodId: row.id,
          scheduleId: schedule.id,
          cutoff: closesAt,
          expires,
        }),
      );
  if (initial) {
    await db.batch([
      resumeAudit,
      db
        .prepare(
          `UPDATE market_periods SET player_locks_at=?,closes_at=MAX(?,opens_at+1),schedule_expires_at=?,status=CASE
          WHEN MAX(?,opens_at+1)<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'LOCKED'
          WHEN ?<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN CASE WHEN status IN ('OPEN','LOCKED') THEN 'PAUSED' ELSE status END
          WHEN status='LOCKED' THEN 'OPEN' WHEN ${resumable} THEN 'OPEN' ELSE status END
          WHERE id=? AND player_locks_at IS NULL AND status IN ('DRAFT','OPEN','PAUSED','LOCKED')
            AND NOT EXISTS(SELECT 1 FROM settlement_runs WHERE market_period_id=?)`,
        )
        .bind(
          now,
          closesAt,
          expires,
          closesAt,
          expires,
          expires,
          row.id,
          row.id,
        ),
      db
        .prepare(
          `INSERT INTO period_player_locks(competition_id,market_period_id,player_id,locks_at)
          SELECT ?,?,l.player_id,l.locks_at FROM (${playerLocksSql} GROUP BY cp.player_id) l
          WHERE EXISTS(SELECT 1 FROM market_periods WHERE id=? AND player_locks_at=?)
          ON CONFLICT DO NOTHING`,
        )
        .bind(
          competitionId,
          row.id,
          closesAt,
          closesAt,
          teams,
          competitionId,
          row.id,
          now,
        ),
      audit(
        'PLAYER_LOCKS_SET',
        'Players lock at their first game of the week (D35)',
        '1',
      ),
    ]);
    return;
  }
  await db.batch([
    resumeAudit,
    db
      .prepare(
        `UPDATE period_player_locks SET locks_at=n.locks_at FROM (${playerLocksSql} GROUP BY cp.player_id) n
        WHERE period_player_locks.competition_id=? AND period_player_locks.market_period_id=?
          AND period_player_locks.player_id=n.player_id AND n.locks_at<period_player_locks.locks_at`,
      )
      .bind(closesAt, closesAt, teams, competitionId, competitionId, row.id),
    db
      .prepare(
        `UPDATE market_periods SET closes_at=MIN(closes_at,?),schedule_expires_at=?,status=CASE
        WHEN MIN(closes_at,?)<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'LOCKED'
        WHEN ?<=CAST(unixepoch('subsec')*1000 AS INTEGER) AND status='OPEN' THEN 'PAUSED'
        WHEN ${resumable} THEN 'OPEN' ELSE status END
        WHERE id=? AND status IN ('DRAFT','OPEN','PAUSED')`,
      )
      .bind(closesAt, expires, closesAt, expires, expires, row.id),
    audit(
      'SCHEDULE_REFRESHED',
      'Imported schedule applied',
      `${row.closes_at}<>${closesAt}`,
    ),
  ]);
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
      // D35: games already played lock only their own players, so a week
      // with results can resume while later games remain.
      const now = Date.now(),
        schedule = await latestSchedule(db, row.season, row.league),
        locks = weekLocks(schedule.data, row.week, now);
      cutoff = Math.min(cutoff, locks.closesAt);
      expires = scheduleExpiry(schedule.data, Math.min(cutoff, locks.nextLock));
      scheduleId = schedule.id;
      if (cutoff <= now || expires <= now || (row.not_before ?? 0) > now)
        throw new AuthError(
          409,
          'RESUME_UNSAFE',
          'Resume requires a fresh schedule and a game still to start this week.',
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
