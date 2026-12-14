import { AuthError } from '../auth/security';
import { prepareSettlement, publishSettlement } from './service';
import { refreshMarketDeadline } from './lifecycle';
import { fillPendingOrders } from '../trading/orders';
import {
  dispatchScheduleRefresh,
  type DispatchConfig,
  type DispatchStatus,
} from './dispatch';
import { importSchemaSql } from './league';

// Preparation reads every settlement input, so a tick attempts it only when the
// result could differ from the last attempt. Hourly rechecks cover inputs that
// the signature below does not track.
const RECHECK_MS = 60 * 60 * 1000;

/** Reduces a preview to what the job needs, so the parsed result is not held
 * in memory while publication reads it again. */
async function prepareSummary(
  db: D1Database,
  competitionId: string,
  periodId: string,
) {
  const preview = await prepareSettlement(db, competitionId, periodId);
  return {
    runId: preview.id,
    status: preview.status,
    notBefore: preview.result.notBefore,
  };
}

/**
 * Every tick advances a bounded number of periods. A ready settlement
 * publishes once its publication time arrives (D36).
 */
export async function runMarketJobs(
  db: D1Database,
  dispatch: DispatchConfig = {},
) {
  const competitions = await db
    .prepare(
      "SELECT id FROM competitions WHERE status='ACTIVE' AND current_period_id IS NOT NULL ORDER BY id",
    )
    .all<{ id: string }>();
  const refreshFailures: string[] = [];
  for (const c of competitions.results) {
    // Player locks are set before orders fill, so a new week's orders wait
    // for players whose games have started (D35).
    try {
      await refreshMarketDeadline(db, c.id);
    } catch {
      refreshFailures.push(c.id);
      await db
        .prepare(
          `INSERT INTO job_checkpoints(id,competition_id,job_type,idempotency_key,status,checkpoint_json,attempts,updated_at)
        VALUES(?,?,'MARKET_REFRESH',?,'FAILED','{"code":"SCHEDULE_REFRESH_FAILED"}',1,?)
        ON CONFLICT(id) DO UPDATE SET status='FAILED',attempts=job_checkpoints.attempts+1,updated_at=excluded.updated_at`,
        )
        .bind(
          `market-refresh:${c.id}`,
          c.id,
          `market-refresh:${c.id}`,
          Date.now(),
        )
        .run();
    }
    // D28: fill orders from a locked week once the next week is open. A
    // failure leaves them pending for the next tick.
    await fillPendingOrders(db, c.id).catch(() => null);
  }
  // A failed start is recorded and retried; it never stops the market job.
  const scheduleRefresh: DispatchStatus = await dispatchScheduleRefresh(
    db,
    dispatch,
  ).catch(() => 'FAILED' as const);
  const startedAt = Date.now();
  const periods = await db
    .prepare(
      `SELECT due.competition_id,due.id,due.inputs FROM (
      SELECT c.id AS competition_id,p.id,j.status,j.updated_at,json_extract(j.checkpoint_json,'$.inputs') AS attempted,
        (SELECT COUNT(*)||':'||COALESCE(MAX(di.completed_at),0) FROM data_imports di WHERE di.status='COMPLETE')
          ||':'||COALESCE((SELECT ss.id FROM schedule_snapshots ss WHERE ss.league=c.league AND ss.season=p.season ORDER BY ss.retrieved_at DESC,ss.id DESC LIMIT 1),'') AS inputs
      FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
      LEFT JOIN job_checkpoints j ON j.id='market-job:'||p.id
      WHERE c.status='ACTIVE' AND p.status IN ('LOCKED','SETTLING')
        AND EXISTS(SELECT 1 FROM data_imports di WHERE di.status='COMPLETE' AND di.schema_version=${importSchemaSql('c.league')}
          AND json_extract(di.manifest_json,'$.season')=p.season AND json_extract(di.manifest_json,'$.week')=p.week)) due
    WHERE due.status IS NULL OR due.status='RUNNING' OR due.attempted IS NOT due.inputs OR due.updated_at<=?
    ORDER BY COALESCE(due.updated_at,0),due.id LIMIT 5`,
    )
    .bind(startedAt - RECHECK_MS)
    .all<{ competition_id: string; id: string; inputs: string }>();
  for (const period of periods.results) {
    let status = 'COMPLETE',
      detail: Record<string, unknown>;
    try {
      const preview = await prepareSummary(
        db,
        period.competition_id,
        period.id,
      );
      detail = { runId: preview.runId, status: preview.status };
      if (preview.status === 'PREPARING') status = 'RUNNING';
      else if (preview.status === 'READY' && Date.now() >= preview.notBefore) {
        // D36: the import's checks passed and the preview is complete, so the
        // settlement publishes without waiting for an administrator.
        await publishSettlement(
          db,
          period.competition_id,
          preview.runId,
          null,
          'Published automatically when the settlement was ready (D36)',
        );
        detail = { runId: preview.runId, status: 'PUBLISHED' };
      }
    } catch (error) {
      status = 'FAILED';
      detail = {
        code: error instanceof AuthError ? error.code : 'PREPARATION_FAILED',
        message:
          error instanceof Error
            ? error.message.slice(0, 1000)
            : 'Preparation failed',
      };
    }
    await db
      .prepare(
        `INSERT INTO job_checkpoints(id,competition_id,job_type,idempotency_key,status,checkpoint_json,attempts,updated_at)
      VALUES(?,?,'MARKET_SETTLEMENT',?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,checkpoint_json=excluded.checkpoint_json,attempts=job_checkpoints.attempts+1,updated_at=excluded.updated_at`,
      )
      .bind(
        `market-job:${period.id}`,
        period.competition_id,
        `market-job:${period.id}`,
        status,
        JSON.stringify({ ...detail, inputs: period.inputs }),
        startedAt,
      )
      .run();
  }
  return {
    checked: competitions.results.length,
    processed: periods.results.length,
    refreshFailures,
    scheduleRefresh,
  };
}
