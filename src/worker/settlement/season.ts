import { AuthError } from '../auth/security';
import { latestSchedule, scheduleExpiry, weekSchedule } from './schedule';

interface OffseasonState {
  continuous: number;
  status: string;
  season: number;
  settingsVersion: number;
  priceVersionId: string;
  periodId: string;
  periodNumber: number;
  periodSeason: number;
  week: number;
  periodStatus: string;
  priceVersionPeriodId: string | null;
}

/**
 * Opens week 1 of the next NFL season in a continuous competition (D17).
 * Cash, holdings, cost basis and the last published prices carry over; the
 * new period's opening price version is the week-18 settlement.
 */
export async function openNextSeason(
  db: D1Database,
  competitionId: string,
  season: number,
  actor: string,
  reason: string,
) {
  // The period ID is derived from the requested season, so a retry after
  // success returns the original period even though the competition advanced.
  const periodId = `season:${competitionId}:${season}`;
  const opened = await db
    .prepare(
      'SELECT id,status FROM market_periods WHERE competition_id=? AND id=?',
    )
    .bind(competitionId, periodId)
    .first<{ id: string; status: string }>();
  if (opened) return { periodId: opened.id, season, status: opened.status };
  const row = await db
    .prepare(
      `SELECT c.continuous,c.status,c.season,c.active_settings_version AS settingsVersion,c.active_price_version_id AS priceVersionId,
      p.id AS periodId,p.period_number AS periodNumber,p.season AS periodSeason,p.week,p.status AS periodStatus,v.market_period_id AS priceVersionPeriodId
      FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
      JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED' WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<OffseasonState>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Current market not found.');
  if (season !== row.season + 1)
    throw new AuthError(
      409,
      'SEASON_SEQUENCE',
      `The next season to open is ${row.season + 1}.`,
    );
  if (
    row.continuous !== 1 ||
    row.status !== 'ACTIVE' ||
    row.periodStatus !== 'COMPLETED' ||
    row.week !== 18 ||
    row.periodSeason !== row.season ||
    row.priceVersionPeriodId !== row.periodId
  )
    throw new AuthError(
      409,
      'OFFSEASON_REQUIRED',
      'The next season opens only after the published week-18 settlement of a continuous competition.',
    );
  const schedule = await latestSchedule(db, season),
    week = weekSchedule(schedule.data, 1),
    expires = scheduleExpiry(schedule.data, week.cutoff),
    now = Date.now();
  if (
    week.cutoff <= now ||
    expires <= now ||
    week.games.some((g) => g.status !== 'SCHEDULED')
  )
    throw new AuthError(
      409,
      'SEASON_OPENING_UNSAFE',
      'Opening the season requires a fresh schedule, a future week-1 cutoff and no games underway.',
    );
  const guard = crypto.randomUUID();
  try {
    await openBatch(row);
  } catch (error) {
    // A concurrent administrator may have opened the same season first.
    const winner = await db
      .prepare(
        'SELECT id,status FROM market_periods WHERE competition_id=? AND id=?',
      )
      .bind(competitionId, periodId)
      .first<{ id: string; status: string }>();
    if (winner) return { periodId: winner.id, season, status: winner.status };
    throw error;
  }
  return { periodId, season, status: 'OPEN' };

  function openBatch(row: OffseasonState) {
    return db.batch([
      // Every value read above is compared again inside the transaction.
      db
        .prepare(
          `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')
      AND EXISTS(SELECT 1 FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
        JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED' AND v.market_period_id=p.id
        WHERE c.id=? AND c.continuous=1 AND c.status='ACTIVE' AND c.season=? AND c.active_settings_version=? AND p.id=? AND p.status='COMPLETED' AND p.week=18)
      AND ?=(SELECT id FROM schedule_snapshots WHERE league='NFL' AND season=? ORDER BY retrieved_at DESC,id DESC LIMIT 1)
      AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER) AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 1 ELSE 0 END)`,
        )
        .bind(
          guard,
          actor,
          competitionId,
          row.season,
          row.settingsVersion,
          row.periodId,
          schedule.id,
          season,
          week.cutoff,
          expires,
        ),
      db
        .prepare(
          `INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id,schedule_expires_at)
      VALUES(?,?,?,?,1,?,?,?,?,?)`,
        )
        .bind(
          periodId,
          competitionId,
          row.periodNumber + 1,
          season,
          row.settingsVersion,
          Math.min(now, week.cutoff - 1),
          week.cutoff,
          row.priceVersionId,
          expires,
        ),
      db
        .prepare(
          `INSERT INTO period_opening_ownership(competition_id,market_period_id,player_id,quantity)
      SELECT cp.competition_id,?,cp.player_id,COALESCE(SUM(h.quantity),0) FROM competition_players cp LEFT JOIN holdings h ON h.competition_id=cp.competition_id AND h.player_id=cp.player_id WHERE cp.competition_id=? GROUP BY cp.competition_id,cp.player_id`,
        )
        .bind(periodId, competitionId),
      db
        .prepare(
          'UPDATE market_periods SET opening_snapshot_sealed_at=? WHERE id=?',
        )
        .bind(now, periodId),
      db
        .prepare(
          'UPDATE competitions SET season=?,current_period_id=? WHERE id=?',
        )
        .bind(season, periodId, competitionId),
      db
        .prepare("UPDATE market_periods SET status='OPEN' WHERE id=?")
        .bind(periodId),
      db
        .prepare(
          "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'SEASON_OPENED',?,?)",
        )
        .bind(
          `season-open:${periodId}`,
          competitionId,
          actor,
          reason,
          JSON.stringify({
            periodId,
            season,
            previousPeriodId: row.periodId,
            priceVersionId: row.priceVersionId,
            scheduleId: schedule.id,
          }),
        ),
      db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(guard),
    ]);
  }
}
