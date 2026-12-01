import { afterEach, beforeEach, expect, it } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import { createSession, hash } from '../../src/worker/auth/security';
import { reconcileMember } from '../../src/worker/db/members';
import { tradingDatabase } from '../helpers/trading-database';

let fixture: Awaited<ReturnType<typeof tradingDatabase>>;
let headers: Record<string, string>;
beforeEach(async () => {
  fixture = await tradingDatabase({
    priceCents: 10000,
    playerIds: ['qb', 'rb', 'wr', 'te', 'qb2', 'rb2'],
  });
  headers = {
    Origin: 'http://localhost',
    'Content-Type': 'application/json',
    Cookie: `__Host-fpm_session=${fixture.session.token}`,
    'X-CSRF-Token': await hash(`csrf:${fixture.session.token}`),
  };
});
afterEach(async () => {
  await fixture?.close();
});
function call(
  action: string,
  body: unknown,
  competition = 'a',
  override: Record<string, string> = {},
) {
  const env: AppBindings = {
    DB: fixture.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  return app.request(
    `http://localhost/api/competitions/${competition}/trades/${action}`,
    {
      method: 'POST',
      headers: { ...headers, ...override },
      body: JSON.stringify(body),
    },
    env,
  );
}
const order = (quantity = 1, playerId = 'qb', key = crypto.randomUUID()) => ({
  quantity,
  playerId,
  priceVersionId: 'v-a',
  idempotencyKey: key,
});
async function buy(quantity = 1, playerId = 'qb') {
  const response = await call('buy', order(quantity, playerId));
  expect(response.status).toBe(200);
  return response.json() as Promise<Record<string, unknown>>;
}
async function reconciled() {
  expect(
    await reconcileMember(fixture.db, { competitionId: 'a', userId: 'alice' }),
  ).toEqual({ cash: [{ difference_cents: 0 }], holdingDifferences: [] });
  expect(
    await fixture.first('SELECT COUNT(*) AS n FROM trade_execution_guards'),
  ).toEqual({ n: 0 });
}

it('previews without changing funds, then buys and liquidates with matching receipts', async () => {
  const preview = await call('preview', {
    side: 'BUY',
    quantity: 2,
    playerId: 'qb',
    priceVersionId: 'v-a',
  });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    allowed: true,
    amountCents: 20000,
    remainingCashCents: 980000,
    resultingQuantity: 2,
    resultingBasisCents: 20000,
  });
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 0,
  });
  await buy(2);
  const sale = await call('sell', order(1));
  expect(await sale.json()).toMatchObject({
    allowed: true,
    remainingCashCents: 990000,
    resultingQuantity: 1,
    resultingBasisCents: 10000,
    realizedGainCents: 0,
  });
  expect((await call('sell', order(1))).status).toBe(200);
  expect(
    await fixture.first(
      "SELECT quantity,total_cost_basis_cents FROM holdings WHERE competition_id='a' AND user_id='alice' AND player_id='qb'",
    ),
  ).toEqual({ quantity: 0, total_cost_basis_cents: 0 });
  await reconciled();
});

it('serializes purchases competing for the last cash without overspending', async () => {
  for (const player of ['qb', 'rb', 'wr', 'te']) await buy(20, player);
  const replies = await Promise.all([
    call('buy', order(20, 'qb2')),
    call('buy', order(20, 'rb2')),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await replies.find((r) => r.status === 409)!.json()).toMatchObject({
    error: { code: 'INSUFFICIENT_CASH' },
  });
  expect(
    await fixture.first(
      "SELECT cash_balance_cents FROM competition_members WHERE competition_id='a' AND user_id='alice'",
    ),
  ).toEqual({ cash_balance_cents: 0 });
  await reconciled();
});

it('serializes simultaneous sales without selling the same shares twice', async () => {
  await buy(2);
  const replies = await Promise.all([
    call('sell', order(2)),
    call('sell', order(2)),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await replies.find((r) => r.status === 409)!.json()).toMatchObject({
    error: { code: 'INSUFFICIENT_SHARES' },
  });
  await reconciled();
});

it('deduplicates concurrent retries and replays the original result after closing', async () => {
  const input = order(2);
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => call('buy', input)),
  );
  expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
  const bodies = await Promise.all(responses.map((r) => r.json()));
  for (const body of bodies) expect(body).toEqual(bodies[0]);
  await fixture.run("UPDATE market_periods SET status='LOCKED' WHERE id='p-a'");
  expect(await (await call('buy', input)).json()).toEqual(bodies[0]);
  expect((await call('buy', order())).status).toBe(409);
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 1,
  });
  await reconciled();
});

it('rejects conflicting payloads under one key and scopes the key to the account/competition', async () => {
  const input = order(1);
  const results = await Promise.all([
    call('buy', input),
    call('buy', { ...input, quantity: 2 }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await results.find((r) => r.status === 409)!.json()).toMatchObject({
    error: { code: 'IDEMPOTENCY_CONFLICT' },
  });
  expect(
    (await call('buy', { ...input, priceVersionId: 'v-b' }, 'b')).status,
  ).toBe(200);
  const bob = await createSession(fixture.db, 'bob');
  const bobHeaders = {
    Cookie: `__Host-fpm_session=${bob.token}`,
    'X-CSRF-Token': await hash(`csrf:${bob.token}`),
  };
  expect(
    (await call('buy', { ...input, priceVersionId: 'v-b' }, 'b', bobHeaders))
      .status,
  ).toBe(200);
  expect((await call('buy', input, 'a', bobHeaders)).status).toBe(404);
  await reconciled();
});

it('rejects stale prices, concentration breaches, malformed input and missing CSRF', async () => {
  expect(
    await (await call('buy', { ...order(), priceVersionId: 'old' })).json(),
  ).toMatchObject({ error: { code: 'STALE_PRICE' } });
  const preview = await call('preview', {
    side: 'BUY',
    quantity: 21,
    playerId: 'qb',
    priceVersionId: 'v-a',
  });
  expect(await preview.json()).toMatchObject({
    allowed: false,
    violations: [{ code: 'CONCENTRATION_LIMIT' }],
  });
  expect((await call('buy', order(21))).status).toBe(409);
  for (const quantity of [0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])
    expect((await call('buy', { ...order(), quantity })).status).toBe(400);
  expect((await call('buy', { ...order(), userId: 'bob' })).status).toBe(400);
  expect((await call('buy', order(), 'a', { 'X-CSRF-Token': '' })).status).toBe(
    403,
  );
  expect(
    (await call('buy', order(), 'a', { Origin: 'https://evil.test' })).status,
  ).toBe(403);
  expect((await call('buy', order(), 'a', { Cookie: '' })).status).toBe(401);
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 0,
  });
});

it('rejects purchases of released players but permits selling their existing shares', async () => {
  await buy(2);
  await fixture.run("UPDATE players SET status='RELEASED' WHERE id='qb'");
  expect(await (await call('buy', order())).json()).toMatchObject({
    error: { code: 'PLAYER_UNAVAILABLE' },
  });
  expect((await call('sell', order())).status).toBe(200);
  await fixture.run(
    "UPDATE competition_players SET sell_enabled=0 WHERE competition_id='a' AND player_id='qb'",
  );
  expect((await call('sell', order())).status).toBe(409);
  await reconciled();
});

it('denies new trades for suspended members and rechecks the deadline without Cron', async () => {
  await fixture.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='alice'",
  );
  expect((await call('buy', order())).status).toBe(403);
  await fixture.run(
    "UPDATE competition_members SET status='ACTIVE' WHERE competition_id='a' AND user_id='alice'",
  );
  await fixture.run("UPDATE market_periods SET closes_at=2 WHERE id='p-a'");
  expect(await (await call('buy', order())).json()).toMatchObject({
    error: { code: 'MARKET_CLOSED' },
  });
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 0,
  });
});

it('rolls back an endpoint failure after holdings were written, then safely retries the same key', async () => {
  const input = order(2);
  await fixture.run(
    "CREATE TRIGGER fail_trade_ledger BEFORE INSERT ON cash_ledger WHEN NEW.entry_type='TRADE' BEGIN SELECT RAISE(ABORT,'injected ledger failure'); END",
  );
  expect((await call('buy', input)).status).toBe(503);
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 0,
  });
  expect(await fixture.first('SELECT COUNT(*) AS n FROM holdings')).toEqual({
    n: 0,
  });
  await reconciled();
  await fixture.run('DROP TRIGGER fail_trade_ledger');
  expect((await call('buy', input)).status).toBe(200);
  await reconciled();
});
