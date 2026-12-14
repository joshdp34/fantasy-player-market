import { z } from 'zod';
import { AuthError, hash, type AuthSession } from '../auth/security';
import type { TradeSide } from '../../shared/trading-contract';
import { readTradingState, tradeStatements } from './repository';
import { evaluateTrade } from './rules';

/**
 * D28: orders placed while a week is locked, and under D35 while the order's
 * player is locked. They fill after the week settles, through the normal trade
 * checks, never at the locked week's prices, so nobody trades on results
 * already known.
 */
export const orderSchema = z.strictObject({
  side: z.enum(['BUY', 'SELL']),
  playerId: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(1000000),
  idempotencyKey: z.string().min(1).max(200),
});
export type OrderInput = z.infer<typeof orderSchema>;

interface OrderRow {
  id: string;
  competition_id: string;
  user_id: string;
  player_id: string;
  side: TradeSide;
  quantity: number;
  idempotency_key: string;
  placed_period_id: string;
  status: string;
}

/** Codes that end an order. Other violations leave it pending for a retry. */
const FINAL_CODES = new Set([
  'INSUFFICIENT_CASH',
  'INSUFFICIENT_SHARES',
  'SHARE_LIMIT',
  'CONCENTRATION_LIMIT',
  'PLAYER_UNAVAILABLE',
  'MEMBERSHIP_REQUIRED',
]);

const orderColumns = `o.id,o.player_id AS playerId,p.display_name AS name,o.side,o.quantity,o.status,o.filled_quantity AS filledQuantity,
  o.message,o.created_at AS createdAt,o.resolved_at AS resolvedAt,t.price_per_share_cents AS fillPriceCents`;

export async function listOrders(
  db: D1Database,
  competitionId: string,
  userId: string,
) {
  const { results } = await db
    .prepare(
      `SELECT ${orderColumns} FROM pending_orders o JOIN players p ON p.id=o.player_id
      LEFT JOIN trades t ON t.competition_id=o.competition_id AND t.user_id=o.user_id AND t.id=o.trade_id
      WHERE o.competition_id=? AND o.user_id=? ORDER BY o.created_at DESC,o.id DESC LIMIT 100`,
    )
    .bind(competitionId, userId)
    .all();
  return { orders: results };
}

/** Places an order while the week or its player is locked. Retries return the same order. */
export async function placeOrder(
  db: D1Database,
  competitionId: string,
  session: AuthSession,
  input: OrderInput,
  now = Date.now(),
) {
  const userId = session.user.id;
  const existing = await db
    .prepare(
      'SELECT id,player_id,side,quantity FROM pending_orders WHERE competition_id=? AND user_id=? AND idempotency_key=?',
    )
    .bind(competitionId, userId, input.idempotencyKey)
    .first<{ id: string; player_id: string; side: string; quantity: number }>();
  if (existing) {
    if (
      existing.player_id !== input.playerId ||
      existing.side !== input.side ||
      existing.quantity !== input.quantity
    )
      throw new AuthError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This request key was already used for a different order.',
      );
    return { id: existing.id, status: 'PENDING' };
  }
  const state = await db
    .prepare(
      `SELECT c.status,m.status AS memberStatus,p.id AS periodId,p.status AS periodStatus,p.closes_at AS closesAt,
      CASE WHEN p.id IS NOT NULL AND cp.player_id IS NOT NULL THEN COALESCE((SELECT locks_at FROM period_player_locks l WHERE l.competition_id=c.id AND l.market_period_id=p.id AND l.player_id=cp.player_id),
        CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END) END AS locksAt,
      s.maximum_shares_per_player AS maxShares,cp.is_tradeable AS tradeable,cp.buy_enabled AS buyEnabled,cp.sell_enabled AS sellEnabled,a.status AS playerStatus
      FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=?
      LEFT JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
      LEFT JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version
      LEFT JOIN competition_players cp ON cp.competition_id=c.id AND cp.player_id=?
      LEFT JOIN players a ON a.id=cp.player_id WHERE c.id=?`,
    )
    .bind(userId, input.playerId, competitionId)
    .first<{
      status: string;
      memberStatus: string;
      periodId: string | null;
      periodStatus: string | null;
      closesAt: number | null;
      locksAt: number | null;
      maxShares: number | null;
      tradeable: number | null;
      buyEnabled: number | null;
      sellEnabled: number | null;
      playerStatus: string | null;
    }>();
  if (!state)
    throw new AuthError(404, 'NOT_FOUND', 'Competition membership not found.');
  if (state.memberStatus !== 'ACTIVE')
    throw new AuthError(
      403,
      'MEMBERSHIP_REQUIRED',
      'Active membership is required to place orders.',
    );
  const locked =
    state.periodStatus === 'LOCKED' ||
    state.periodStatus === 'SETTLING' ||
    (state.periodStatus === 'OPEN' &&
      ((state.closesAt !== null && state.closesAt <= now) ||
        state.locksAt === null ||
        state.locksAt <= now));
  if (state.status !== 'ACTIVE' || !state.periodId || !locked)
    throw new AuthError(
      409,
      'ORDERS_UNAVAILABLE',
      'Orders are for players whose games have started this week. Trade this player directly.',
    );
  if (
    state.tradeable !== 1 ||
    (input.side === 'BUY'
      ? state.buyEnabled !== 1 || state.playerStatus === 'RELEASED'
      : state.sellEnabled !== 1)
  )
    throw new AuthError(
      409,
      'PLAYER_UNAVAILABLE',
      `This player is unavailable for ${input.side === 'BUY' ? 'purchases' : 'sales'}.`,
    );
  if (state.maxShares !== null && input.quantity > state.maxShares)
    throw new AuthError(
      409,
      'SHARE_LIMIT',
      `An order can be for at most ${state.maxShares} shares.`,
    );
  const id = crypto.randomUUID();
  const result = await db
    .prepare(
      `INSERT INTO pending_orders(id,competition_id,user_id,player_id,side,quantity,idempotency_key,placed_period_id,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=?
        WHERE c.id=? AND c.current_period_id=? AND m.status='ACTIVE')
      ON CONFLICT(competition_id,user_id,idempotency_key) DO NOTHING`,
    )
    .bind(
      id,
      competitionId,
      userId,
      input.playerId,
      input.side,
      input.quantity,
      input.idempotencyKey,
      state.periodId,
      now,
      userId,
      competitionId,
      state.periodId,
    )
    .run();
  if (!result.meta.changes)
    return placeOrder(db, competitionId, session, input, now);
  return { id, status: 'PENDING' };
}

export async function cancelOrder(
  db: D1Database,
  competitionId: string,
  userId: string,
  orderId: string,
  now = Date.now(),
) {
  const result = await db
    .prepare(
      "UPDATE pending_orders SET status='CANCELLED',resolved_at=?,message='Cancelled by the member' WHERE id=? AND competition_id=? AND user_id=? AND status='PENDING'",
    )
    .bind(now, orderId, competitionId, userId)
    .run();
  if (!result.meta.changes)
    throw new AuthError(
      409,
      'ORDER_RESOLVED',
      'This order has already filled, been rejected or been cancelled.',
    );
  return { id: orderId, status: 'CANCELLED' };
}

/**
 * Fills pending orders once a later week is open and their players are not
 * locked (D35): real members first, then
 * simulated users (D31), oldest first within each group. Each fill is
 * one atomic trade at the open week's prices. An order that cannot fill in
 * full fills the largest quantity that passes every check, or is rejected.
 */
export async function fillPendingOrders(
  db: D1Database,
  competitionId: string,
  now = Date.now(),
  // Each order takes about two queries; a paid Worker run allows 1,000.
  limit = 300,
) {
  const period = await db
    .prepare(
      `SELECT p.id,p.status,p.opens_at AS opensAt,p.closes_at AS closesAt FROM competitions c
      JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id WHERE c.id=? AND c.status='ACTIVE'`,
    )
    .bind(competitionId)
    .first<{ id: string; status: string; opensAt: number; closesAt: number }>();
  const outcome = { filled: 0, rejected: 0, waiting: 0 };
  if (
    !period ||
    period.status !== 'OPEN' ||
    now < period.opensAt ||
    now >= period.closesAt
  )
    return outcome;
  const { results } = await db
    .prepare(
      `SELECT o.* FROM pending_orders o JOIN users u ON u.id=o.user_id JOIN market_periods p ON p.id=?
      WHERE o.competition_id=? AND o.status='PENDING' AND o.placed_period_id<>p.id
        AND COALESCE((SELECT locks_at FROM period_player_locks l WHERE l.competition_id=o.competition_id AND l.market_period_id=p.id AND l.player_id=o.player_id),
          CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END)>?
      ORDER BY u.is_sim,o.created_at,o.id LIMIT ?`,
    )
    .bind(period.id, competitionId, now, limit)
    .all<OrderRow>();
  for (const order of results) {
    const result = await fillOrder(db, order, now);
    outcome[result]++;
  }
  return outcome;
}

async function fillOrder(
  db: D1Database,
  order: OrderRow,
  now: number,
): Promise<'filled' | 'rejected' | 'waiting'> {
  const scope = { competitionId: order.competition_id, userId: order.user_id };
  const snapshot = await readTradingState(db, scope, order.player_id);
  if (!snapshot) return reject(db, order, 'Membership not found.', now);
  const state = snapshot.state;
  const evaluate = (quantity: number) =>
    evaluateTrade(
      state,
      {
        side: order.side,
        playerId: order.player_id,
        priceVersionId: state.priceVersionId ?? '',
        quantity,
      },
      now,
    );
  const owned =
    state.holdings.find((h) => h.playerId === order.player_id)?.quantity ?? 0;
  let high = Math.min(
    order.quantity,
    order.side === 'SELL' ? owned : (state.maxShares ?? order.quantity),
  );
  const first = evaluate(1);
  if (!first.allowed) {
    const code = first.violations[0]!.code;
    if (!FINAL_CODES.has(code)) return 'waiting';
    return reject(db, order, first.violations[0]!.message, now);
  }
  // Cash, share and concentration limits are monotonic in the quantity.
  let low = 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (evaluate(mid).allowed) low = mid;
    else high = mid - 1;
  }
  const result = evaluate(low);
  const id = crypto.randomUUID(),
    guard = crypto.randomUUID();
  const input = {
    side: order.side,
    playerId: order.player_id,
    priceVersionId: state.priceVersionId!,
    quantity: low,
    idempotencyKey: `order:${order.id}`,
  };
  const fingerprint = await hash(
    JSON.stringify([input.side, input.playerId, input.priceVersionId, low]),
  );
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM pending_orders WHERE id=? AND status='PENDING') THEN 1 ELSE 0 END)",
        )
        .bind(guard, order.id),
      ...tradeStatements(
        db,
        scope,
        input,
        null,
        snapshot.serialized,
        fingerprint,
        {
          id,
          periodId: state.periodId!,
          priceCents: result.priceCents!,
          amountCents: result.amountCents!,
          basisDeltaCents: result.basisDeltaCents!,
          resultingQuantity: result.resultingQuantity!,
          resultingBasisCents: result.resultingBasisCents!,
          response: {
            ...result,
            tradeId: id,
            competitionId: order.competition_id,
            orderId: order.id,
          },
        },
      ),
      db
        .prepare(
          "UPDATE pending_orders SET status='FILLED',filled_quantity=?,trade_id=?,resolved_at=?,message=? WHERE id=? AND status='PENDING'",
        )
        .bind(
          low,
          id,
          now,
          low < order.quantity
            ? `Filled ${low} of ${order.quantity} shares; the rest would break a trading limit.`
            : null,
          order.id,
        ),
      db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(guard),
    ]);
    return 'filled';
  } catch (error) {
    if (
      error instanceof Error &&
      /trade_snapshot_current|market_inputs_current/.test(error.message)
    )
      return 'waiting';
    throw error;
  }
}

async function reject(
  db: D1Database,
  order: OrderRow,
  message: string,
  now: number,
) {
  await db
    .prepare(
      "UPDATE pending_orders SET status='REJECTED',message=?,resolved_at=? WHERE id=? AND status='PENDING'",
    )
    .bind(message, now, order.id)
    .run();
  return 'rejected' as const;
}
