/**
 * D31: simulated users rebalance by their original purchase rule (D29).
 *
 * Simulated user k puts (100 - k)% of their portfolio value into the
 * best-value players (performance rating per dollar) and the rest into random
 * players, then makes only the sales and purchases needed to get there. An
 * open market trades at once; a locked week, or a locked player in an open
 * week (D35), places D28 orders. Every trade
 * goes through the app's rule evaluation and atomic snapshot check.
 */
import { AuthError, hash, type AuthSession } from '../src/worker/auth/security';
import { placeOrder } from '../src/worker/trading/orders';
import {
  readTradingState,
  tradeStatements,
} from '../src/worker/trading/repository';
import { evaluateTrade } from '../src/worker/trading/rules';
import { createMembership } from '../src/worker/db/members';

export interface PlanPlayer {
  playerId: string;
  price: number;
  rating: number;
  buyable: boolean;
  sellable: boolean;
}
export interface PlanInput {
  k: number;
  cash: number;
  holdings: ReadonlyMap<string, number>;
  players: readonly PlanPlayer[];
  maxShares: number;
  maxConcentration: number;
  random: () => number;
}

/** Deterministic generator, as in the seed script. */
export function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Target share counts. The total cost never exceeds the portfolio value. */
export function planTargets(input: PlanInput) {
  const byId = new Map(input.players.map((p) => [p.playerId, p]));
  const targets = new Map<string, number>();
  let total = input.cash;
  let kept = 0;
  for (const [playerId, quantity] of input.holdings) {
    const player = byId.get(playerId);
    if (!player) throw new Error(`Held player ${playerId} has no price.`);
    total += quantity * player.price;
    // A position that cannot be sold stays as it is.
    if (!player.sellable) {
      targets.set(playerId, quantity);
      kept += quantity * player.price;
    }
  }
  let cash = total - kept;
  const room = (p: PlanPlayer, budget: number) =>
    Math.max(
      0,
      Math.min(
        Math.min(
          input.maxShares,
          Math.floor((total * input.maxConcentration) / p.price),
        ) - (targets.get(p.playerId) ?? 0),
        Math.floor(budget / p.price),
      ),
    );
  const take = (p: PlanPlayer, quantity: number) => {
    targets.set(p.playerId, (targets.get(p.playerId) ?? 0) + quantity);
    cash -= quantity * p.price;
  };
  const buyable = input.players.filter((p) => p.buyable);
  const ranked = [...buyable].sort(
    (a, b) =>
      b.rating / b.price - a.rating / a.price ||
      a.playerId.localeCompare(b.playerId),
  );
  let budget = Math.min(cash, Math.floor((total * (100 - input.k)) / 100));
  for (const p of ranked) {
    const quantity = room(p, budget);
    if (quantity > 0) {
      take(p, quantity);
      budget -= quantity * p.price;
    }
  }
  for (;;) {
    const open = buyable.filter((p) => room(p, cash) > 0);
    if (!open.length) break;
    const p = open[Math.floor(input.random() * open.length)]!;
    take(p, 1 + Math.floor(input.random() * room(p, cash)));
  }
  return targets;
}

/** Changes from current holdings, every sale before any purchase. */
export function planChanges(
  holdings: ReadonlyMap<string, number>,
  targets: ReadonlyMap<string, number>,
) {
  return [...new Set([...holdings.keys(), ...targets.keys()])]
    .map((playerId) => {
      const target = targets.get(playerId) ?? 0;
      return {
        playerId,
        target,
        delta: target - (holdings.get(playerId) ?? 0),
      };
    })
    .filter((c) => c.delta !== 0)
    .sort(
      (a, b) =>
        Number(a.delta > 0) - Number(b.delta > 0) ||
        a.playerId.localeCompare(b.playerId),
    );
}

/**
 * Adds every simulated user who is not yet a member of an active competition,
 * for example a second league's competition. Each membership takes the D18
 * starting-cash quote through createMembership and writes the same audit
 * entry as a join. Withdrawn memberships are left alone. Returns the number
 * of users added.
 */
export async function joinSimulatedUsers(
  db: D1Database,
  competitionId: string,
  log: (message: string) => void = () => {},
) {
  const competition = await db
    .prepare(
      "SELECT 1 AS ok FROM competitions WHERE id=? AND status='ACTIVE' AND ends_at>CAST(unixepoch('subsec')*1000 AS INTEGER)",
    )
    .bind(competitionId)
    .first();
  if (!competition) throw new Error('The competition is not active.');
  const { results } = await db
    .prepare(
      `SELECT u.id FROM users u WHERE u.is_sim=1
      AND NOT EXISTS(SELECT 1 FROM competition_members m WHERE m.competition_id=? AND m.user_id=u.id) ORDER BY u.id`,
    )
    .bind(competitionId)
    .all<{ id: string }>();
  if (!results.length)
    throw new Error(
      'Every simulated user is already a member, or none exist. Seed them first; see docs/SIMULATION.md.',
    );
  for (const [index, { id: userId }] of results.entries()) {
    const member = await createMembership(db, { competitionId, userId });
    const auditId = `membership-join:${member.id}`;
    await db
      .prepare(
        `INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json)
        SELECT ?,?,?,'MEMBERSHIP_JOINED','Simulated user joined (D29)',json_object('startingCashCents',?)
        WHERE NOT EXISTS(SELECT 1 FROM audit_logs WHERE id=?)`,
      )
      .bind(auditId, competitionId, userId, member.starting_cash_cents, auditId)
      .run();
    if ((index + 1) % 25 === 0)
      log(`Joined ${index + 1} of ${results.length}.`);
  }
  return results.length;
}

export interface SimulationOptions {
  competitionId: string;
  /** Distinguishes an intended extra round in the same week. */
  round?: string;
  dryRun?: boolean;
  concurrency?: number;
  log?: (message: string) => void;
}
export interface SimulationResult {
  mode: 'TRADES' | 'ORDERS';
  week: number;
  users: number;
  sales: number;
  purchases: number;
  shares: number;
  unchanged: number;
  skipped: number;
}

// These end the run. Anything else affects only one trade.
const STOP_CODES = new Set([
  'MARKET_CLOSED',
  'STALE_SCHEDULE',
  'STALE_PRICE',
  'PRICES_UNAVAILABLE',
  'ORDERS_UNAVAILABLE',
]);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

interface Period {
  competitionStatus: string;
  endsAt: number;
  id: string;
  week: number;
  status: string;
  opensAt: number;
  closesAt: number;
  scheduleExpiresAt: number | null;
  versionId: string | null;
  maxShares: number;
  maxConcentration: number;
  now: number;
}

function requireOpen(period: Period) {
  if (period.status === 'PAUSED')
    throw new Error(
      'The market is paused. Upload a fresh schedule and resume it first.',
    );
  if (
    period.status !== 'OPEN' ||
    period.opensAt > period.now ||
    period.endsAt <= period.now
  )
    throw new Error(`The market is not open (${period.status}).`);
  if (
    period.scheduleExpiresAt !== null &&
    period.scheduleExpiresAt <= period.now
  )
    throw new Error(
      'The game schedule has expired. Upload a fresh schedule first.',
    );
}

export async function runSimulation(
  db: D1Database,
  options: SimulationOptions,
): Promise<SimulationResult> {
  const { competitionId } = options;
  const log = options.log ?? (() => {});
  const period = await db
    .prepare(
      `SELECT c.status AS competitionStatus,c.ends_at AS endsAt,p.id,p.week,p.status,p.opens_at AS opensAt,p.closes_at AS closesAt,p.schedule_expires_at AS scheduleExpiresAt,
      c.active_price_version_id AS versionId,s.maximum_shares_per_player AS maxShares,s.maximum_concentration AS maxConcentration,
      CAST(unixepoch('subsec')*1000 AS INTEGER) AS now
      FROM competitions c JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id
      JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<Period>();
  if (!period || period.competitionStatus !== 'ACTIVE' || !period.versionId)
    throw new Error('The competition has no active market.');
  const versionId = period.versionId;
  // Database time decides the mode; this computer's clock can be off.
  const clockOffset = period.now - Date.now();
  const now = () => Date.now() + clockOffset;
  const locked =
    period.status === 'LOCKED' ||
    period.status === 'SETTLING' ||
    (period.status === 'OPEN' && period.closesAt <= period.now);
  if (!locked) requireOpen(period);
  const mode = locked ? 'ORDERS' : 'TRADES';

  const rows = await db
    .prepare(
      `SELECT mp.player_id AS playerId,mp.final_price_cents AS price,mp.performance_rating AS rating,
      cp.is_tradeable AS tradeable,cp.buy_enabled AS buyEnabled,cp.sell_enabled AS sellEnabled,p.status
      FROM market_prices mp JOIN competition_players cp ON cp.competition_id=mp.competition_id AND cp.player_id=mp.player_id
      JOIN players p ON p.id=mp.player_id WHERE mp.competition_id=? AND mp.price_version_id=? ORDER BY mp.player_id`,
    )
    .bind(competitionId, versionId)
    .all<{
      playerId: string;
      price: number;
      rating: number;
      tradeable: number;
      buyEnabled: number;
      sellEnabled: number;
      status: string;
    }>();
  const players: PlanPlayer[] = rows.results.map((p) => ({
    playerId: p.playerId,
    price: p.price,
    rating: p.rating,
    buyable:
      p.tradeable === 1 &&
      p.buyEnabled === 1 &&
      p.status.toUpperCase() !== 'RELEASED',
    sellable: p.tradeable === 1 && p.sellEnabled === 1,
  }));
  const { results: members } = await db
    .prepare(
      `SELECT u.id,m.cash_balance_cents AS cash FROM competition_members m JOIN users u ON u.id=m.user_id AND u.is_sim=1
      WHERE m.competition_id=? AND m.status='ACTIVE' ORDER BY u.id`,
    )
    .bind(competitionId)
    .all<{ id: string; cash: number }>();
  if (!members.length) throw new Error('There are no simulated users.');
  const { results: held } = await db
    .prepare(
      `SELECT h.user_id AS userId,h.player_id AS playerId,h.quantity FROM holdings h JOIN users u ON u.id=h.user_id AND u.is_sim=1
      WHERE h.competition_id=? AND h.quantity>0`,
    )
    .bind(competitionId)
    .all<{ userId: string; playerId: string; quantity: number }>();
  // D35: an earlier order for a player who is locked this week waits for a
  // later week, so it does not hold up this run.
  const { results: orders } = await db
    .prepare(
      `SELECT o.user_id AS userId,o.player_id AS playerId,o.idempotency_key AS key,o.placed_period_id AS periodId,o.status,
        COALESCE((SELECT locks_at FROM period_player_locks l WHERE l.competition_id=o.competition_id AND l.market_period_id=p.id AND l.player_id=o.player_id),
          CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END)<=CAST(unixepoch('subsec')*1000 AS INTEGER) AS locked
      FROM pending_orders o JOIN users u ON u.id=o.user_id AND u.is_sim=1 JOIN market_periods p ON p.id=?
      WHERE o.competition_id=? AND (o.status='PENDING' OR o.placed_period_id=p.id)`,
    )
    .bind(period.id, competitionId)
    .all<{
      userId: string;
      playerId: string;
      key: string;
      periodId: string;
      status: string;
      locked: number;
    }>();
  const earlier = orders.filter(
    (o) => o.status === 'PENDING' && o.periodId !== period.id,
  );
  const waiting = locked ? 0 : earlier.filter((o) => !o.locked).length;
  // A user's players with an earlier order still queued are left alone.
  const queued = new Set(earlier.map((o) => `${o.userId}|${o.playerId}`));
  if (waiting)
    throw new Error(
      `${waiting} earlier simulated orders are still being filled. Run this again when they finish.`,
    );
  const placed = new Set(orders.map((o) => `${o.userId}|${o.key}`));

  // The same week, mode and round give the same plan, so a repeated run only
  // finishes what an interrupted run left undone.
  const label = `${period.id}:${mode}:${options.round ?? '1'}`;
  const plans: {
    userId: string;
    turn: number;
    changes: ReturnType<typeof planChanges>;
  }[] = [];
  for (const member of members) {
    const match = /^sim-(\d{3})$/.exec(member.id);
    if (!match) throw new Error(`Unexpected simulated user ID ${member.id}.`);
    const holdings = new Map(
      held
        .filter((h) => h.userId === member.id)
        .map((h) => [h.playerId, h.quantity]),
    );
    const digest = await hash(`${label}:${member.id}`);
    const random = generator(parseInt(digest.slice(0, 8), 16));
    const turn = random();
    const targets = planTargets({
      k: Number(match[1]),
      cash: member.cash,
      holdings,
      players,
      maxShares: period.maxShares,
      maxConcentration: period.maxConcentration,
      random,
    });
    plans.push({
      userId: member.id,
      turn,
      changes: planChanges(holdings, targets).filter(
        (c) => !queued.has(`${member.id}|${c.playerId}`),
      ),
    });
  }
  // Users take their turns in random order.
  plans.sort((a, b) => a.turn - b.turn || a.userId.localeCompare(b.userId));

  const result: SimulationResult = {
    mode,
    week: period.week,
    users: plans.length,
    sales: 0,
    purchases: 0,
    shares: 0,
    unchanged: 0,
    skipped: 0,
  };
  const count = (delta: number) => {
    if (delta < 0) result.sales++;
    else result.purchases++;
    result.shares += Math.abs(delta);
  };
  const planned = plans.reduce((n, p) => n + p.changes.length, 0);
  log(
    locked
      ? `Week ${period.week} is locked: ${planned} orders for the next week's opening prices.`
      : `Week ${period.week} is open: ${planned} trades to make now.`,
  );
  if (options.dryRun) {
    for (const plan of plans) for (const c of plan.changes) count(c.delta);
    return result;
  }

  async function tradeTo(userId: string, playerId: string, target: number) {
    const scope = { competitionId, userId };
    for (let attempt = 0; attempt < 5; attempt++) {
      // Reading again after an uncertain failure shows whether it committed.
      const snapshot = await readTradingState(db, scope, playerId);
      if (!snapshot) throw new Error(`Membership missing for ${userId}.`);
      const state = snapshot.state;
      if (state.periodId !== period!.id)
        throw new AuthError(409, 'STALE_PRICE', 'The week changed.');
      const owned =
        state.holdings.find((h) => h.playerId === playerId)?.quantity ?? 0;
      const delta = target - owned;
      if (!delta) return 'unchanged';
      const side = delta < 0 ? ('SELL' as const) : ('BUY' as const);
      const evaluate = (quantity: number) =>
        evaluateTrade(
          state,
          { side, playerId, priceVersionId: versionId, quantity },
          now(),
        );
      let quantity = Math.abs(delta);
      let evaluated = evaluate(quantity);
      const stop = evaluated.violations.find((v) => STOP_CODES.has(v.code));
      if (stop) throw new AuthError(409, stop.code, stop.message);
      // D35: a player whose game has started takes an order instead.
      if (evaluated.violations.some((v) => v.code === 'PLAYER_LOCKED'))
        return order(userId, playerId, delta);
      while (!evaluated.allowed && quantity > 1)
        evaluated = evaluate(--quantity);
      if (!evaluated.allowed) return 'skipped';
      const id = crypto.randomUUID();
      try {
        await db.batch([
          // Only simulated users may trade here without a session.
          db
            .prepare(
              'INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND is_sim=1) THEN 1 ELSE 0 END)',
            )
            .bind(id, userId),
          ...tradeStatements(
            db,
            scope,
            {
              side,
              playerId,
              priceVersionId: versionId,
              quantity,
              idempotencyKey: `sim:${id}`,
            },
            null,
            snapshot.serialized,
            await hash(JSON.stringify([side, playerId, versionId, quantity])),
            {
              id,
              periodId: state.periodId,
              priceCents: evaluated.priceCents!,
              amountCents: evaluated.amountCents!,
              basisDeltaCents: evaluated.basisDeltaCents!,
              resultingQuantity: evaluated.resultingQuantity!,
              resultingBasisCents: evaluated.resultingBasisCents!,
              response: {
                ...evaluated,
                tradeId: id,
                competitionId,
                simulated: true,
              },
            },
          ),
          db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(id),
        ]);
        count(side === 'SELL' ? -quantity : quantity);
        return 'done';
      } catch (error) {
        if (attempt === 4) throw error;
        await pause(250 * 2 ** attempt);
      }
    }
    return 'skipped';
  }

  let lastOrder = 0;
  async function order(userId: string, playerId: string, delta: number) {
    const side = delta < 0 ? ('SELL' as const) : ('BUY' as const);
    const idempotencyKey = `sim:${label}:${playerId}:${side}`;
    if (placed.has(`${userId}|${idempotencyKey}`)) return 'unchanged';
    for (let attempt = 0; ; attempt++) {
      // Later orders have later times, so a user's sales fill first.
      lastOrder = Math.max(lastOrder + 1, now());
      try {
        await placeOrder(
          db,
          competitionId,
          { user: { id: userId } } as AuthSession,
          { side, playerId, quantity: Math.abs(delta), idempotencyKey },
          lastOrder,
        );
        count(delta);
        return 'done';
      } catch (error) {
        if (error instanceof AuthError) {
          if (error.code === 'IDEMPOTENCY_CONFLICT') return 'unchanged';
          if (STOP_CODES.has(error.code)) throw error;
          return 'skipped';
        }
        if (attempt === 4) throw error;
        await pause(250 * 2 ** attempt);
      }
    }
  }

  const queue = [...plans];
  const failures: unknown[] = [];
  let finished = 0;
  const worker = async () => {
    for (;;) {
      const plan = queue.shift();
      if (!plan) return;
      try {
        for (const change of plan.changes) {
          if (failures.length) return;
          const outcome = locked
            ? await order(plan.userId, change.playerId, change.delta)
            : await tradeTo(plan.userId, change.playerId, change.target);
          if (outcome === 'unchanged') result.unchanged++;
          if (outcome === 'skipped') result.skipped++;
        }
      } catch (error) {
        failures.push(error);
        return;
      }
      finished++;
      if (finished % 10 === 0)
        log(`${finished} of ${plans.length} users done.`);
    }
  };
  await Promise.all(
    Array.from({ length: options.concurrency ?? 6 }, () => worker()),
  );
  if (failures.length) {
    const reason =
      failures[0] instanceof Error ? failures[0].message : String(failures[0]);
    throw new Error(
      `Stopped after ${result.sales + result.purchases} ${locked ? 'orders' : 'trades'}: ${reason} Run it again to finish the rest.`,
    );
  }
  return result;
}
