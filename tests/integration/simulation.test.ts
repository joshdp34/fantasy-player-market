import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { createMembership } from '../../src/worker/db/members';
import { freezeOpeningOwnership } from '../../src/worker/db/periods';
import { fillPendingOrders, placeOrder } from '../../src/worker/trading/orders';
import type { AuthSession } from '../../src/worker/auth/security';
import {
  generator,
  joinSimulatedUsers,
  planChanges,
  planTargets,
  runSimulation,
} from '../../scripts/simulation';

const playerIds = Array.from({ length: 10 }, (_, i) => `p${i}`);
const sims = ['sim-000', 'sim-050', 'sim-099'];
let f: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  f = await tradingDatabase({ playerIds });
  for (const id of sims) {
    await f.run(
      "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,is_sim) VALUES(?,?,?,?,'sim',?,1)",
      id,
      `${id}@sim.invalid`,
      id,
      id.replace('-', '_'),
      id,
    );
    await createMembership(f.db, { competitionId: 'a', userId: id });
  }
});
afterEach(async () => {
  await f?.close();
});
const count = async (sql: string) => Number((await f.first(sql))!.n);
const reconciled = () =>
  count(
    `SELECT (SELECT COUNT(*) FROM cash_reconciliation WHERE difference_cents<>0)
      +(SELECT COUNT(*) FROM holdings_reconciliation WHERE quantity_difference<>0 OR cost_basis_difference_cents<>0) n`,
  );
const portfolio = async (userId: string) =>
  count(
    `SELECT m.cash_balance_cents+COALESCE((SELECT SUM(quantity*7000) FROM holdings h WHERE h.competition_id='a' AND h.user_id=m.user_id),0) n
    FROM competition_members m WHERE m.competition_id='a' AND m.user_id='${userId}'`,
  );
async function lock() {
  await f.run(
    "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
    Date.now() - 1000,
  );
}
async function openNext() {
  await f.run(
    "INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES('p2','a',2,2026,2,1,1,?,'v-a')",
    Date.now() + 3600000,
  );
  await freezeOpeningOwnership(f.db, { competitionId: 'a', periodId: 'p2' });
  await f.run("UPDATE market_periods SET status='SETTLING' WHERE id='p-a'");
  await f.run("UPDATE market_periods SET status='COMPLETED' WHERE id='p-a'");
  await f.run("UPDATE competitions SET current_period_id='p2' WHERE id='a'");
  await f.run("UPDATE market_periods SET status='OPEN' WHERE id='p2'");
}

it('splits each portfolio between best value and random players', () => {
  const players = Array.from({ length: 30 }, (_, i) => ({
    playerId: `x${String(i).padStart(2, '0')}`,
    price: 1000 + i * 100,
    rating: 30 - i,
    buyable: i !== 1,
    sellable: true,
  }));
  const input = {
    cash: 500,
    holdings: new Map([
      ['x01', 50],
      ['x29', 50],
    ]),
    players,
    maxShares: 50,
    maxConcentration: 0.2,
    random: generator(1),
  };
  const total = 500 + 50 * 1100 + 50 * 3900;
  for (const k of [0, 50, 99]) {
    const targets = planTargets({ ...input, k, random: generator(k) });
    let cost = 0;
    for (const [id, quantity] of targets) {
      const price = players.find((p) => p.playerId === id)!.price;
      expect(quantity).toBeLessThanOrEqual(50);
      expect(quantity * price).toBeLessThanOrEqual(total * 0.2);
      cost += quantity * price;
    }
    // It spends until nothing is affordable, and drops the unbuyable player.
    expect(total - cost).toBeLessThan(1000);
    expect(total - cost).toBeGreaterThanOrEqual(0);
    expect(targets.get('x01') ?? 0).toBe(0);
    const changes = planChanges(input.holdings, targets);
    const firstBuy = changes.findIndex((c) => c.delta > 0);
    expect(changes.slice(firstBuy).every((c) => c.delta > 0)).toBe(true);
  }
  // User 0 buys the best value first; a position that cannot be sold stays.
  expect(planTargets({ ...input, k: 0 }).get('x00')).toBe(50);
  const stuck = players.map((p) =>
    p.playerId === 'x29' ? { ...p, sellable: false, buyable: false } : p,
  );
  expect(planTargets({ ...input, players: stuck, k: 99 }).get('x29')).toBe(50);
});

it('trades at once while the week is open and repeats nothing', async () => {
  const plan = await runSimulation(f.db, { competitionId: 'a', dryRun: true });
  expect(await count('SELECT COUNT(*) n FROM trades')).toBe(0);
  const result = await runSimulation(f.db, { competitionId: 'a' });
  expect(result).toEqual(plan);
  expect(result).toMatchObject({ mode: 'TRADES', users: 3, skipped: 0 });
  expect(result.purchases).toBeGreaterThan(0);
  expect(await count('SELECT COUNT(*) n FROM trades')).toBe(result.purchases);
  expect(
    await count(
      "SELECT COUNT(*) n FROM trades t JOIN users u ON u.id=t.user_id WHERE u.is_sim=0 OR t.competition_id<>'a'",
    ),
  ).toBe(0);
  for (const id of sims) expect(await portfolio(id)).toBe(1000000);
  expect(await reconciled()).toBe(0);

  // The same week gives the same plan, so a second double-click does nothing.
  expect(await runSimulation(f.db, { competitionId: 'a' })).toMatchObject({
    sales: 0,
    purchases: 0,
  });
  // An extra round sells and buys.
  const second = await runSimulation(f.db, { competitionId: 'a', round: '2' });
  expect(second.sales).toBeGreaterThan(0);
  expect(second.purchases).toBeGreaterThan(0);
  for (const id of sims) expect(await portfolio(id)).toBe(1000000);
  expect(await reconciled()).toBe(0);
});

it('finishes an interrupted run', async () => {
  let calls = 0;
  const interrupted = new Proxy(f.db, {
    get(target, key) {
      if (key === 'batch')
        return (statements: D1PreparedStatement[]) => {
          if (++calls > 4) throw new Error('connection lost');
          return target.batch(statements);
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  await expect(
    runSimulation(interrupted, { competitionId: 'a', concurrency: 1 }),
  ).rejects.toThrow(/Stopped after 4 trades: connection lost/);
  await runSimulation(f.db, { competitionId: 'a' });
  expect(await runSimulation(f.db, { competitionId: 'a' })).toMatchObject({
    sales: 0,
    purchases: 0,
  });
  for (const id of sims) expect(await portfolio(id)).toBe(1000000);
  expect(await reconciled()).toBe(0);
}, 30000);

it('places orders while the week is locked, and they fill next week', async () => {
  await runSimulation(f.db, { competitionId: 'a' });
  await lock();
  const trades = await count('SELECT COUNT(*) n FROM trades');
  const result = await runSimulation(f.db, { competitionId: 'a' });
  expect(result.mode).toBe('ORDERS');
  expect(result.sales).toBeGreaterThan(0);
  expect(await count('SELECT COUNT(*) n FROM trades')).toBe(trades);
  const orders = result.sales + result.purchases;
  expect(await count('SELECT COUNT(*) n FROM pending_orders')).toBe(orders);
  // Every user's sales come before their purchases.
  expect(
    await count(
      "SELECT COUNT(*) n FROM pending_orders s JOIN pending_orders b ON b.user_id=s.user_id AND b.side='BUY' AND s.side='SELL' AND b.created_at<=s.created_at",
    ),
  ).toBe(0);
  // Repeating places nothing new.
  expect(await runSimulation(f.db, { competitionId: 'a' })).toMatchObject({
    sales: 0,
    purchases: 0,
    unchanged: orders,
  });
  // A real member's later order still fills first.
  await placeOrder(
    f.db,
    'a',
    { user: { id: 'alice' } } as AuthSession,
    { side: 'BUY', playerId: 'p0', quantity: 1, idempotencyKey: 'real' },
    Date.now() + 60000,
  );
  await openNext();
  await fillPendingOrders(f.db, 'a', Date.now(), 1);
  expect(
    await f.first("SELECT status FROM pending_orders WHERE user_id='alice'"),
  ).toEqual({ status: 'FILLED' });
  // New trades wait until the queued orders finish.
  await expect(runSimulation(f.db, { competitionId: 'a' })).rejects.toThrow(
    /still being filled/,
  );
  const filled = await fillPendingOrders(f.db, 'a');
  expect(filled).toEqual({ filled: orders, rejected: 0, waiting: 0 });
  for (const id of sims) expect(await portfolio(id)).toBe(1000000);
  expect(await reconciled()).toBe(0);
});

it('refuses a paused market or an expired schedule', async () => {
  await f.run("UPDATE market_periods SET schedule_expires_at=1 WHERE id='p-a'");
  await expect(runSimulation(f.db, { competitionId: 'a' })).rejects.toThrow(
    /schedule has expired/,
  );
  await f.run("UPDATE market_periods SET status='PAUSED' WHERE id='p-a'");
  await expect(runSimulation(f.db, { competitionId: 'a' })).rejects.toThrow(
    /paused/,
  );
  expect(await count('SELECT COUNT(*) n FROM trades')).toBe(0);
});

it('adds simulated users who are not yet members, once', async () => {
  await f.run(
    "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,is_sim) VALUES('sim-100','sim-100@sim.invalid','sim-100','sim_100','sim','sim-100',1)",
  );
  expect(await joinSimulatedUsers(f.db, 'a')).toBe(1);
  expect(
    await f.first(
      "SELECT m.starting_cash_cents AS cash,a.action FROM competition_members m JOIN audit_logs a ON a.id='membership-join:'||m.id WHERE m.competition_id='a' AND m.user_id='sim-100'",
    ),
  ).toEqual({ cash: 1000000, action: 'MEMBERSHIP_JOINED' });
  // Everyone is a member now, and a real account is never added.
  await expect(joinSimulatedUsers(f.db, 'a')).rejects.toThrow(
    /already a member/,
  );
  expect(
    await count(
      "SELECT COUNT(*) n FROM competition_members m JOIN users u ON u.id=m.user_id AND u.is_sim=0 WHERE m.competition_id='a'",
    ),
  ).toBe(1);
  // The new member trades with the others.
  const result = await runSimulation(f.db, { competitionId: 'a' });
  expect(result.users).toBe(sims.length + 1);
  expect(await reconciled()).toBe(0);
});
