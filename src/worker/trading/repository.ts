import type { PricingConfig } from '../../shared/engine/pricing';
import type { TradeExecution, TradeScope } from '../../shared/trading-contract';

export interface TradingState {
  competitionStatus: string;
  competitionEndsAt: number;
  memberStatus: string;
  cashCents: number;
  periodId: string | null;
  periodStatus: string | null;
  opensAt: number | null;
  closesAt: number | null;
  scheduleExpiresAt?: number | null;
  priceVersionId: string | null;
  openingPriceVersionId: string | null;
  priceStatus: string | null;
  settingsVersion: number | null;
  maxShares: number | null;
  maxConcentration: number | null;
  feeRate: number | null;
  playerId: string | null;
  tradeable: number | null;
  buyEnabled: number | null;
  sellEnabled: number | null;
  playerStatus: string | null;
  priceCents: number | null;
  /** D35: when this player locks for the period. Missing in older tests. */
  locksAt?: number | null;
  /** fpm-v2 (D32) prices move with each trade; fpm-v1 trades at priceCents. */
  formulaVersion?: string | null;
  pricing?: PricingConfig | null;
  /** This period's opening ownership and net shares bought, for live prices. */
  openingShares?: number | null;
  netShares?: number | null;
  holdings: {
    playerId: string;
    quantity: number;
    basisCents: number;
    priceCents: number | null;
    openingShares?: number | null;
    netShares?: number | null;
  }[];
}

// One statement reads a consistent snapshot. The identical expression is evaluated
// inside the write transaction, including every holding used to value the portfolio.
const snapshotSql = `SELECT json_patch(json_object(
  'competitionStatus',c.status,'competitionEndsAt',c.ends_at,
  'memberStatus',m.status,'cashCents',m.cash_balance_cents,
  'periodId',p.id,'periodStatus',p.status,'opensAt',p.opens_at,'closesAt',p.closes_at,'scheduleExpiresAt',p.schedule_expires_at,
  'priceVersionId',c.active_price_version_id,'openingPriceVersionId',p.opening_price_version_id,
  'priceStatus',v.status,'settingsVersion',p.settings_version,
  'maxShares',s.maximum_shares_per_player,'maxConcentration',s.maximum_concentration,'feeRate',s.transaction_fee_rate,
  'formulaVersion',s.formula_version,
  'pricing',CASE WHEN s.formula_version='fpm-v2' THEN json_object('weights',json(s.performance_weights_json),
    'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,
    'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0) END
  ),json_object('playerId',cp.player_id,'tradeable',cp.is_tradeable,'buyEnabled',cp.buy_enabled,'sellEnabled',cp.sell_enabled,
  'playerStatus',athlete.status,'priceCents',mp.final_price_cents,
  'locksAt',CASE WHEN p.id IS NOT NULL AND cp.player_id IS NOT NULL THEN COALESCE((SELECT locks_at FROM period_player_locks WHERE competition_id=c.id AND market_period_id=p.id AND player_id=cp.player_id),CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END) END,
  'openingShares',(SELECT quantity FROM period_opening_ownership WHERE competition_id=c.id AND market_period_id=p.id AND player_id=cp.player_id),
  'netShares',(SELECT shares_bought-shares_sold FROM period_player_demand WHERE competition_id=c.id AND market_period_id=p.id AND player_id=cp.player_id),
  'holdings',json((SELECT json_group_array(json_object('playerId',owned.player_id,'quantity',owned.quantity,'basisCents',owned.total_cost_basis_cents,'priceCents',owned.final_price_cents,
    'openingShares',owned.opening,'netShares',owned.net))
    FROM (SELECT h.player_id,h.quantity,h.total_cost_basis_cents,hp.final_price_cents,oo.quantity AS opening,d.shares_bought-d.shares_sold AS net FROM holdings h
      LEFT JOIN market_prices hp ON hp.competition_id=h.competition_id AND hp.player_id=h.player_id AND hp.price_version_id=c.active_price_version_id
      LEFT JOIN period_opening_ownership oo ON oo.competition_id=h.competition_id AND oo.market_period_id=p.id AND oo.player_id=h.player_id
      LEFT JOIN period_player_demand d ON d.competition_id=h.competition_id AND d.market_period_id=p.id AND d.player_id=h.player_id
      WHERE h.competition_id=c.id AND h.user_id=m.user_id AND h.quantity>0 ORDER BY h.player_id) owned))
)) AS snapshot
FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=?
LEFT JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
LEFT JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version
LEFT JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id
LEFT JOIN competition_players cp ON cp.competition_id=c.id AND cp.player_id=?
LEFT JOIN players athlete ON athlete.id=cp.player_id
LEFT JOIN market_prices mp ON mp.competition_id=c.id AND mp.price_version_id=c.active_price_version_id AND mp.player_id=cp.player_id
WHERE c.id=?`;

export async function readTradingState(
  db: D1Database,
  scope: TradeScope,
  playerId: string,
) {
  const row = await db
    .prepare(snapshotSql)
    .bind(scope.userId, playerId, scope.competitionId)
    .first<{ snapshot: string }>();
  return row
    ? {
        serialized: row.snapshot,
        state: JSON.parse(row.snapshot) as TradingState,
      }
    : null;
}
export async function readTradeReceipt(
  db: D1Database,
  scope: TradeScope,
  key: string,
) {
  return db
    .prepare(
      'SELECT request_fingerprint,response_json FROM trades WHERE competition_id=? AND user_id=? AND idempotency_key=?',
    )
    .bind(scope.competitionId, scope.userId, key)
    .first<{ request_fingerprint: string; response_json: string }>();
}

export interface TradeProposal {
  id: string;
  periodId: string;
  priceCents: number;
  amountCents: number;
  basisDeltaCents: number;
  resultingQuantity: number;
  resultingBasisCents: number;
  response: Record<string, unknown>;
}

/** Internal persistence primitive. The service must validate its proposal against
 * the supplied snapshot. This comparison proves those inputs still hold at execution. */
export function tradeStatements(
  db: D1Database,
  scope: TradeScope,
  input: TradeExecution,
  // Null only for D28 order fills, authorized when placed, and the operator's
  // simulated-user script (D31), which checks users.is_sim in the same batch.
  sessionHash: string | null,
  snapshot: string,
  fingerprint: string,
  proposal: TradeProposal,
) {
  const now = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
  return [
    db
      .prepare(
        `INSERT INTO trade_execution_guards(id,passed)
      VALUES (?,CASE WHEN (${snapshotSql})=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND revoked_at IS NULL AND expires_at>${now}))
        AND EXISTS(SELECT 1 FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
          JOIN competition_members m ON m.competition_id=c.id AND m.user_id=?
          WHERE c.id=? AND c.status='ACTIVE' AND m.status='ACTIVE' AND p.status='OPEN'
            AND p.opens_at<=${now} AND p.closes_at>${now} AND c.ends_at>${now}
            AND (p.schedule_expires_at IS NULL OR p.schedule_expires_at>${now})
            AND COALESCE((SELECT locks_at FROM period_player_locks l WHERE l.competition_id=c.id AND l.market_period_id=p.id AND l.player_id=?),
              CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END)>${now})
        THEN 1 ELSE 0 END)`,
      )
      .bind(
        proposal.id,
        scope.userId,
        input.playerId,
        scope.competitionId,
        snapshot,
        sessionHash,
        sessionHash,
        scope.userId,
        scope.userId,
        scope.competitionId,
        input.playerId,
      ),
    db
      .prepare(
        `INSERT INTO trades(id,competition_id,market_period_id,user_id,player_id,price_version_id,
      trade_type,quantity,price_per_share_cents,total_amount_cents,cost_basis_delta_cents,
      idempotency_key,request_fingerprint,response_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,json_set(?,'$.executedAt',(SELECT executed_at FROM trade_execution_guards WHERE id=?)),
        (SELECT executed_at FROM trade_execution_guards WHERE id=?))`,
      )
      .bind(
        proposal.id,
        scope.competitionId,
        proposal.periodId,
        scope.userId,
        input.playerId,
        input.priceVersionId,
        input.side,
        input.quantity,
        proposal.priceCents,
        proposal.amountCents,
        proposal.basisDeltaCents,
        input.idempotencyKey,
        fingerprint,
        JSON.stringify(proposal.response),
        proposal.id,
        proposal.id,
      ),
    db
      .prepare(
        `INSERT INTO holdings(competition_id,user_id,player_id,quantity,total_cost_basis_cents,updated_at)
      VALUES(?,?,?,?,?,(SELECT executed_at FROM trade_execution_guards WHERE id=?))
      ON CONFLICT(competition_id,user_id,player_id) DO UPDATE SET quantity=excluded.quantity,
        total_cost_basis_cents=excluded.total_cost_basis_cents,updated_at=excluded.updated_at`,
      )
      .bind(
        scope.competitionId,
        scope.userId,
        input.playerId,
        proposal.resultingQuantity,
        proposal.resultingBasisCents,
        proposal.id,
      ),
    db
      .prepare(
        `INSERT INTO cash_ledger(id,competition_id,user_id,entry_type,trade_id,amount_cents,created_at)
      VALUES(?,?,?,'TRADE',?,?,(SELECT executed_at FROM trade_execution_guards WHERE id=?))`,
      )
      .bind(
        `trade:${proposal.id}`,
        scope.competitionId,
        scope.userId,
        proposal.id,
        input.side === 'BUY' ? -proposal.amountCents : proposal.amountCents,
        proposal.id,
      ),
    db
      .prepare('DELETE FROM trade_execution_guards WHERE id=?')
      .bind(proposal.id),
  ];
}
