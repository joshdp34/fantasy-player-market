import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import {
  cancelOrder,
  fillPendingOrders,
  listOrders,
  placeOrder,
} from '../../src/worker/trading/orders';
import { freezeOpeningOwnership } from '../../src/worker/db/periods';
import type { AuthSession } from '../../src/worker/auth/security';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
let session: AuthSession;
beforeEach(async () => {
  f = await tradingDatabase();
  session = {
    user: {
      id: 'alice',
      email: 'alice@example.test',
      display_name: 'Alice',
      username: 'alice_fpm',
      role: 'user',
    },
    tokenHash: f.session.tokenHash,
    csrfToken: '',
    expiresAt: Date.now() + 60000,
  };
});
afterEach(async () => {
  await f?.close();
});
const order = (playerId: string, side: 'BUY' | 'SELL', quantity: number) => ({
  side,
  playerId,
  quantity,
  idempotencyKey: `${side}-${playerId}-${quantity}`,
});

it('queues orders while a week is locked and fills them at the next week', async () => {
  // Orders are not for an open market.
  await expect(
    placeOrder(f.db, 'a', session, order('qb', 'BUY', 10)),
  ).rejects.toMatchObject({ code: 'ORDERS_UNAVAILABLE' });
  await f.run(
    "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
    Date.now() - 1000,
  );
  const buy = await placeOrder(f.db, 'a', session, order('qb', 'BUY', 10));
  expect(buy.status).toBe('PENDING');
  // A retry returns the same order; reusing the key for another order fails.
  expect(
    (await placeOrder(f.db, 'a', session, order('qb', 'BUY', 10))).id,
  ).toBe(buy.id);
  await expect(
    placeOrder(f.db, 'a', session, {
      ...order('qb', 'BUY', 10),
      quantity: 11,
    }),
  ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const sell = await placeOrder(f.db, 'a', session, order('rb', 'SELL', 5));
  const cancelled = await placeOrder(f.db, 'a', session, order('rb', 'BUY', 1));
  await cancelOrder(f.db, 'a', 'alice', cancelled.id);
  await expect(
    cancelOrder(f.db, 'a', 'alice', cancelled.id),
  ).rejects.toMatchObject({ code: 'ORDER_RESOLVED' });

  // Nothing fills while the week is still locked.
  expect(await fillPendingOrders(f.db, 'a')).toEqual({
    filled: 0,
    rejected: 0,
    waiting: 0,
  });

  // The next week opens.
  await f.run(
    "INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES('p2','a',2,2026,2,1,1,?,'v-a')",
    Date.now() + 3600000,
  );
  await freezeOpeningOwnership(f.db, { competitionId: 'a', periodId: 'p2' });
  await f.run("UPDATE market_periods SET status='SETTLING' WHERE id='p-a'");
  await f.run("UPDATE market_periods SET status='COMPLETED' WHERE id='p-a'");
  await f.run("UPDATE competitions SET current_period_id='p2' WHERE id='a'");
  await f.run("UPDATE market_periods SET status='OPEN' WHERE id='p2'");
  expect(await fillPendingOrders(f.db, 'a')).toEqual({
    filled: 1,
    rejected: 1,
    waiting: 0,
  });
  const trade = await f.first(
    "SELECT market_period_id,quantity,price_per_share_cents FROM trades WHERE user_id='alice' AND competition_id='a'",
  );
  expect(trade).toEqual({
    market_period_id: 'p2',
    quantity: 10,
    price_per_share_cents: 7000,
  });
  const { orders } = await listOrders(f.db, 'a', 'alice');
  expect(
    Object.fromEntries(
      orders.map((o) => [String(o.id), [o.status, o.filledQuantity]]),
    ),
  ).toEqual({
    [buy.id]: ['FILLED', 10],
    [sell.id]: ['REJECTED', null],
    [cancelled.id]: ['CANCELLED', null],
  });
  // A second run fills nothing again.
  expect(await fillPendingOrders(f.db, 'a')).toEqual({
    filled: 0,
    rejected: 0,
    waiting: 0,
  });
});

it('fills the largest quantity the limits allow', async () => {
  await f.run(
    "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
    Date.now() - 1000,
  );
  // $10,000 at $70 a share and a 20% concentration limit allows 28 shares.
  const big = await placeOrder(f.db, 'a', session, order('qb', 'BUY', 50));
  await f.run(
    "INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES('p2','a',2,2026,2,1,1,?,'v-a')",
    Date.now() + 3600000,
  );
  await freezeOpeningOwnership(f.db, { competitionId: 'a', periodId: 'p2' });
  await f.run("UPDATE market_periods SET status='SETTLING' WHERE id='p-a'");
  await f.run("UPDATE market_periods SET status='COMPLETED' WHERE id='p-a'");
  await f.run("UPDATE competitions SET current_period_id='p2' WHERE id='a'");
  await f.run("UPDATE market_periods SET status='OPEN' WHERE id='p2'");
  await fillPendingOrders(f.db, 'a');
  const { orders } = await listOrders(f.db, 'a', 'alice');
  expect(orders[0]).toMatchObject({
    id: big.id,
    status: 'FILLED',
    filledQuantity: 28,
  });
});
