import { AuthError, hash } from '../auth/security';
import {
  claimSettlementLease,
  leasedSettlementBatch,
  releaseSettlementLease,
  renewSettlementLease,
  type SettlementLease,
} from './lease';
import {
  currentInputGuard,
  parseMarketState,
  readMarketState,
  type MarketState,
} from './inputs';
import { readParts, writeParts, type StoredRef } from '../db/parts';
import { calculateSettlement, type SettlementResult } from './calculate';
import { scheduleExpiry, weekSchedule } from './schedule';
import { refreshMarketDeadline } from './lifecycle';

interface Run {
  id: string;
  competition_id: string;
  market_period_id: string;
  status: string;
  checkpoint_json: string;
  input_fingerprint: string;
  state_json: string;
  result_json: string;
}
export async function getSettlement(
  db: D1Database,
  competitionId: string,
  id: string,
) {
  const row = await db
    .prepare(
      `SELECT r.*,i.state_json,i.result_json FROM settlement_runs r JOIN settlement_inputs i ON i.run_id=r.id WHERE r.competition_id=? AND r.id=?`,
    )
    .bind(competitionId, id)
    .first<Run>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Settlement preview not found.');
  // The full result lives in stored parts (migration 0017).
  const stored = JSON.parse(row.result_json) as { stored?: StoredRef };
  if (stored.stored)
    row.result_json = await readParts(
      db,
      'SETTLEMENT_RESULT',
      row.id,
      stored.stored,
    );
  return row;
}
export async function settlementPreview(
  db: D1Database,
  competitionId: string,
  id: string,
) {
  const run = await getSettlement(db, competitionId, id);
  return {
    id: run.id,
    status: run.status,
    fingerprint: run.input_fingerprint,
    progress: JSON.parse(run.checkpoint_json),
    result: JSON.parse(run.result_json) as SettlementResult,
  };
}

function priceChunk(
  db: D1Database,
  competitionId: string,
  version: string,
  rows: SettlementResult['prices'],
) {
  const body = JSON.stringify(rows);
  return [
    db
      .prepare(
        `INSERT INTO market_prices(competition_id,price_version_id,player_id,previous_price_cents,performance_rating,
    performance_target_dollars,fundamental_price_dollars,starting_shares_outstanding,shares_bought,shares_sold,net_demand,demand_adjustment,
    unrestricted_price_dollars,lower_limit_cents,upper_limit_cents,final_price_cents,percentage_change,explanation_json)
    SELECT ?,?,json_extract(p.value,'$.playerId'),json_extract(p.value,'$.previousPriceCents'),json_extract(p.value,'$.performanceRating'),
    json_extract(p.value,'$.targetPrice'),json_extract(p.value,'$.fundamentalPrice'),json_extract(p.value,'$.startingSharesOutstanding'),
    json_extract(p.value,'$.sharesBought'),json_extract(p.value,'$.sharesSold'),json_extract(p.value,'$.demand'),json_extract(p.value,'$.demandAdjustment'),
    json_extract(p.value,'$.unrestrictedPrice'),json_extract(p.value,'$.lowerLimitCents'),json_extract(p.value,'$.upperLimitCents'),
    json_extract(p.value,'$.finalPriceCents'),json_extract(p.value,'$.percentageChange'),p.value FROM json_each(?) p`,
      )
      .bind(competitionId, version, body),
    db
      .prepare(
        `INSERT INTO settlement_observations(competition_id,price_version_id,player_id,observation_order,stats_revision_id,fantasy_points,effective_weight)
    SELECT ?,?,json_extract(p.value,'$.playerId'),CAST(o.key AS INTEGER)+1,json_extract(o.value,'$.revisionId'),json_extract(o.value,'$.fantasyPoints'),json_extract(o.value,'$.effectiveWeight')
    FROM json_each(?) p,json_each(p.value,'$.observations') o`,
      )
      .bind(competitionId, version, body),
  ];
}
function portfolioChunk(
  db: D1Database,
  competitionId: string,
  version: string,
  rows: SettlementResult['portfolios'],
) {
  return db
    .prepare(
      `INSERT INTO portfolio_snapshots(competition_id,price_version_id,user_id,cash_balance_cents,holdings_value_cents,total_portfolio_value_cents,portfolio_return,leaderboard_rank)
    SELECT ?,?,json_extract(m.value,'$.userId'),json_extract(m.value,'$.cashCents'),json_extract(m.value,'$.holdingsCents'),json_extract(m.value,'$.totalCents'),json_extract(m.value,'$.seasonReturn'),json_extract(m.value,'$.rank') FROM json_each(?) m`,
    )
    .bind(competitionId, version, JSON.stringify(rows));
}

/** Rows staged per batch. A price row with its observations is about 1.5 KB. */
const PRICE_ROWS = 100,
  PORTFOLIO_ROWS = 200;
/** A request stops starting new batches after this long; the next request or
 * market job continues from the stored checkpoint. */
const PREPARE_BUDGET_MS = 10_000;

/** Bounded preparation; repeated Cron/API calls continue the stored checkpoint. */
export async function prepareSettlement(
  db: D1Database,
  competitionId: string,
  periodId: string,
  maxBatches = 1_000,
) {
  const published = await db
    .prepare(
      "SELECT id FROM settlement_runs WHERE competition_id=? AND market_period_id=? AND status='PUBLISHED'",
    )
    .bind(competitionId, periodId)
    .first<{ id: string }>();
  if (published) return settlementPreview(db, competitionId, published.id);
  let lease = await claimSettlementLease(db, competitionId, periodId);
  try {
    const input = await readMarketState(db, competitionId, periodId);
    const fingerprint = await hash(`settlement-v1:${input.serialized}`);
    let existing = await db
      .prepare(
        'SELECT id FROM settlement_runs WHERE competition_id=? AND market_period_id=? AND input_fingerprint=?',
      )
      .bind(competitionId, periodId, fingerprint)
      .first<{ id: string }>();
    if (!existing) {
      const result = await calculateSettlement(db, input.state);
      // The result's parts are written first, in bounded batches, under the new
      // run ID; they are read only after the guarded batch below commits.
      const id = crypto.randomUUID(),
        stored = await writeParts(
          db,
          'SETTLEMENT_RESULT',
          id,
          JSON.stringify(result),
        );
      lease = await renewSettlementLease(db, lease);
      const guard = currentInputGuard(
        db,
        competitionId,
        periodId,
        input.serialized,
      );
      await leasedSettlementBatch(db, lease, [
        guard.statement,
        db
          .prepare(
            'INSERT INTO settlement_runs(id,competition_id,market_period_id,settings_version,input_fingerprint,checkpoint_json) VALUES(?,?,?,?,?,?)',
          )
          .bind(
            id,
            competitionId,
            periodId,
            input.state.settingsVersion,
            fingerprint,
            JSON.stringify({ stage: 'PRICES', offset: 0 }),
          ),
        db
          .prepare(
            'INSERT INTO settlement_inputs(run_id,state_json,result_json,created_at) VALUES(?,?,?,?)',
          )
          .bind(id, input.serialized, JSON.stringify({ stored }), Date.now()),
        db
          .prepare(
            "INSERT INTO price_versions(id,competition_id,kind,market_period_id,settlement_run_id,settings_version) VALUES(?,?,'SETTLEMENT',?,?,?)",
          )
          .bind(
            `price:${id}`,
            competitionId,
            periodId,
            id,
            input.state.settingsVersion,
          ),
        db
          .prepare(
            "UPDATE market_periods SET status='SETTLING' WHERE id=? AND status='LOCKED'",
          )
          .bind(periodId),
        guard.cleanup,
      ]);
      existing = { id };
    }
    // The run and its result are read once per request. Each batch still
    // compares the current inputs, and the lease fences other preparers.
    const run = await getSettlement(db, competitionId, existing.id);
    const result = JSON.parse(run.result_json) as SettlementResult;
    const progress = JSON.parse(run.checkpoint_json) as {
      stage: 'PRICES' | 'PORTFOLIOS' | 'READY';
      offset: number;
    };
    const deadline = Date.now() + PREPARE_BUDGET_MS;
    for (
      let batch = 0;
      batch < maxBatches &&
      run.status !== 'READY' &&
      progress.stage !== 'READY' &&
      (batch === 0 || Date.now() < deadline);
      batch++
    ) {
      const guard = currentInputGuard(
        db,
        competitionId,
        periodId,
        run.state_json,
      );
      const writes: D1PreparedStatement[] = [];
      if (progress.stage === 'PRICES') {
        const rows = result.prices.slice(
          progress.offset,
          progress.offset + PRICE_ROWS,
        );
        writes.push(...priceChunk(db, competitionId, `price:${run.id}`, rows));
        progress.offset += rows.length;
        if (progress.offset === result.prices.length) {
          progress.stage = 'PORTFOLIOS';
          progress.offset = 0;
        }
      } else if (progress.stage === 'PORTFOLIOS') {
        const rows = result.portfolios.slice(
          progress.offset,
          progress.offset + PORTFOLIO_ROWS,
        );
        if (rows.length)
          writes.push(
            portfolioChunk(db, competitionId, `price:${run.id}`, rows),
          );
        progress.offset += rows.length;
        if (progress.offset === result.portfolios.length)
          progress.stage = 'READY';
      }
      lease = await renewSettlementLease(db, lease);
      await leasedSettlementBatch(db, lease, [
        guard.statement,
        ...writes,
        db
          .prepare(
            "UPDATE settlement_runs SET checkpoint_json=?,status=? WHERE id=? AND status='PREPARING'",
          )
          .bind(
            JSON.stringify(progress),
            progress.stage === 'READY' ? 'READY' : 'PREPARING',
            run.id,
          ),
        guard.cleanup,
      ]);
    }
    return settlementPreview(db, competitionId, existing.id);
  } finally {
    await releaseSettlementLease(db, lease);
  }
}

async function publishBatch(
  db: D1Database,
  lease: SettlementLease,
  run: Run,
  state: MarketState,
  result: SettlementResult,
  // Null for automatic publication by the market job (D36).
  actor: string | null,
  reason: string,
) {
  const now = Date.now(),
    version = `price:${run.id}`,
    nextId = `next:${run.id}`;
  if (now < result.notBefore)
    throw new AuthError(
      409,
      'PUBLICATION_TOO_EARLY',
      'NFL publication opens on Tuesday in America/Chicago, after final data is complete.',
    );
  const nextGames = result.next
    ? weekSchedule(state.schedule!.data, result.next.week).games
    : [];
  const expires = result.next
    ? scheduleExpiry(state.schedule!.data, result.next.cutoff)
    : null;
  if (result.next && result.next.cutoff > now && expires! <= now)
    throw new AuthError(
      409,
      'STALE_SCHEDULE',
      'Refresh the schedule and prepare a new preview before publication.',
    );
  const guard = currentInputGuard(
    db,
    state.competitionId,
    state.periodId,
    run.state_json,
    actor ?? undefined,
  );
  const completeId = crypto.randomUUID();
  const writes: D1PreparedStatement[] = [
    guard.statement,
    db
      .prepare(
        "UPDATE market_periods SET status='SETTLING' WHERE id=? AND status='LOCKED'",
      )
      .bind(state.periodId),
    db
      .prepare(
        `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM settlement_runs WHERE id=? AND status='READY')
      AND (SELECT COUNT(*) FROM market_prices WHERE competition_id=? AND price_version_id=?)=?
      AND (SELECT COUNT(*) FROM portfolio_snapshots WHERE competition_id=? AND price_version_id=?)=?
      AND (SELECT COUNT(*) FROM settlement_observations WHERE competition_id=? AND price_version_id=?)=?
      AND CAST(unixepoch('subsec')*1000 AS INTEGER)>=? THEN 1 ELSE 0 END)`,
      )
      .bind(
        completeId,
        run.id,
        state.competitionId,
        version,
        result.prices.length,
        state.competitionId,
        version,
        result.portfolios.length,
        state.competitionId,
        version,
        result.prices.reduce((n, p) => n + p.observations.length, 0),
        result.notBefore,
      ),
    db
      .prepare(
        "UPDATE price_versions SET status='PUBLISHED',published_at=? WHERE id=? AND status='STAGED'",
      )
      .bind(now, version),
    db
      .prepare(
        "UPDATE settlement_runs SET status='PUBLISHED',published_at=? WHERE id=? AND status='READY'",
      )
      .bind(now, run.id),
    db
      .prepare(
        "UPDATE market_periods SET status='COMPLETED',settled_at=? WHERE id=? AND status='SETTLING'",
      )
      .bind(now, state.periodId),
  ];
  if (result.next) {
    writes.push(
      db
        .prepare(
          `INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id,schedule_expires_at,not_before)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          nextId,
          state.competitionId,
          state.periodNumber + 1,
          state.season,
          result.next.week,
          state.activeSettingsVersion,
          Math.min(now, result.next.cutoff - 1),
          result.next.cutoff,
          version,
          expires,
          result.notBefore,
        ),
      db
        .prepare(
          `INSERT INTO period_opening_ownership(competition_id,market_period_id,player_id,quantity)
        SELECT cp.competition_id,?,cp.player_id,COALESCE(SUM(h.quantity),0) FROM competition_players cp LEFT JOIN holdings h ON h.competition_id=cp.competition_id AND h.player_id=cp.player_id WHERE cp.competition_id=? GROUP BY cp.competition_id,cp.player_id`,
        )
        .bind(nextId, state.competitionId),
      db
        .prepare(
          'UPDATE market_periods SET opening_snapshot_sealed_at=? WHERE id=?',
        )
        .bind(now, nextId),
      db
        .prepare(
          'UPDATE competitions SET active_price_version_id=?,current_period_id=? WHERE id=?',
        )
        .bind(version, nextId, state.competitionId),
      db
        .prepare(
          `UPDATE market_periods SET status=CASE WHEN closes_at>CAST(unixepoch('subsec')*1000 AS INTEGER) AND schedule_expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER) AND ?=1 THEN 'OPEN' ELSE 'LOCKED' END WHERE id=?`,
        )
        .bind(Number(nextGames.every((g) => g.status === 'SCHEDULED')), nextId),
    );
  } else
    writes.push(
      // A continuous competition keeps its completed week-18 period as the
      // current period during the offseason; a season competition completes.
      db
        .prepare(
          state.continuous
            ? 'UPDATE competitions SET active_price_version_id=? WHERE id=? AND continuous=1'
            : "UPDATE competitions SET active_price_version_id=?,status='COMPLETED' WHERE id=? AND continuous=0",
        )
        .bind(version, state.competitionId),
    );
  // D21: additions priced by this settlement enter at this period, and
  // position changes found in its frozen import take effect at this week.
  writes.push(
    db
      .prepare(
        `UPDATE player_additions SET entry_period_id=?,entry_season=?,entry_week=?
      WHERE competition_id=? AND entry_period_id IS NULL AND player_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(
        state.periodId,
        state.season,
        state.week,
        state.competitionId,
        JSON.stringify(result.additions ?? []),
      ),
    db
      .prepare(
        `INSERT INTO competition_player_positions(competition_id,player_id,position,season,week,import_id,price_version_id,created_at)
      SELECT ?,json_extract(c.value,'$.playerId'),json_extract(c.value,'$.position'),?,?,?,?,? FROM json_each(?) c`,
      )
      .bind(
        state.competitionId,
        state.season,
        state.week,
        result.currentImportId ?? null,
        version,
        now,
        JSON.stringify(result.positionChanges ?? []),
      ),
  );
  writes.push(
    db
      .prepare(
        "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'SETTLEMENT_PUBLISHED',?,?)",
      )
      .bind(
        `publish:${run.id}`,
        state.competitionId,
        actor,
        reason,
        JSON.stringify({
          runId: run.id,
          fingerprint: run.input_fingerprint,
          priceVersionId: version,
        }),
      ),
    guard.cleanup,
    db
      .prepare('DELETE FROM market_operation_guards WHERE id=?')
      .bind(completeId),
  );
  await leasedSettlementBatch(db, lease, writes);
}
export async function publishSettlement(
  db: D1Database,
  competitionId: string,
  id: string,
  // Null for automatic publication by the market job (D36).
  actor: string | null,
  reason: string,
) {
  let run = await getSettlement(db, competitionId, id);
  if (run.status === 'PUBLISHED')
    return { runId: id, priceVersionId: `price:${id}`, status: 'PUBLISHED' };
  if (run.status !== 'READY')
    throw new AuthError(
      409,
      'PREVIEW_NOT_READY',
      'Finish preparing the exact preview before publishing.',
    );
  let lease: SettlementLease;
  try {
    lease = await claimSettlementLease(db, competitionId, run.market_period_id);
  } catch (error) {
    run = await getSettlement(db, competitionId, id);
    if (run.status === 'PUBLISHED')
      return { runId: id, priceVersionId: `price:${id}`, status: 'PUBLISHED' };
    throw error;
  }
  try {
    run = await getSettlement(db, competitionId, id);
    await publishBatch(
      db,
      lease,
      run,
      await parseMarketState(db, competitionId, run.state_json),
      JSON.parse(run.result_json) as SettlementResult,
      actor,
      reason,
    );
  } finally {
    await releaseSettlementLease(db, lease);
  }
  // D35: set the new week's player locks at once. A failure leaves the week
  // locking at its first game until the next market job sets them.
  await refreshMarketDeadline(db, competitionId).catch(() => null);
  return { runId: id, priceVersionId: `price:${id}`, status: 'PUBLISHED' };
}
