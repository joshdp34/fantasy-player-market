import { afterEach, expect, it } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import { hash } from '../../src/worker/auth/security';
import { reconcileMember } from '../../src/worker/db/members';
import { prepareSettlement } from '../../src/worker/settlement/service';
import { tradingDatabase } from '../helpers/trading-database';
import { settlementDatabase, playerId } from '../helpers/settlement-database';

// D32: under fpm-v2 each trade moves the price until the week's cutoff.
let fixture: {
  db: D1Database;
  session: { token: string };
  close: () => Promise<void>;
  first: (
    sql: string,
    ...args: (string | number | null)[]
  ) => Promise<Record<string, unknown> | null>;
  run: (sql: string, ...args: (string | number | null)[]) => Promise<unknown>;
};
afterEach(async () => {
  await fixture?.close();
});

async function request(path: string, body?: unknown) {
  const env: AppBindings = {
    DB: fixture.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  return app.request(
    `http://localhost/api/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        Cookie: `__Host-fpm_session=${fixture.session.token}`,
        'X-CSRF-Token': await hash(`csrf:${fixture.session.token}`),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
const trade = (
  side: 'buy' | 'sell',
  quantity: number,
  extra: Record<string, unknown> = {},
  player = 'qb',
) =>
  request(`competitions/a/trades/${side}`, {
    playerId: player,
    priceVersionId: 'v-a',
    quantity,
    idempotencyKey: crypto.randomUUID(),
    ...extra,
  });
const live = () =>
  tradingDatabase({
    priceCents: 10000,
    playerIds: ['qb', 'rb'],
    formulaVersion: 'fpm-v2',
  });

it('prices each share at the live price and returns the same amount on a round trip', async () => {
  fixture = await live();
  // No shares held at the open, so the liquidity floor (200) applies:
  // each net share moves the price by 10000 * 0.2 / 200 = 10 cents.
  const preview = await request('competitions/a/trades/preview', {
    side: 'BUY',
    playerId: 'qb',
    priceVersionId: 'v-a',
    quantity: 2,
  });
  expect(await preview.json()).toMatchObject({
    allowed: true,
    livePricing: true,
    quoteCents: 10000,
    nextQuoteCents: 10020,
    amountCents: 20010,
    priceCents: 10005,
  });
  const first = await trade('buy', 2, { limitAmountCents: 20010 });
  expect(await first.json()).toMatchObject({ amountCents: 20010 });
  const second = await trade('buy', 1);
  expect(await second.json()).toMatchObject({
    amountCents: 10020,
    priceCents: 10020,
    nextQuoteCents: 10030,
  });
  const sale = await trade('sell', 3);
  expect(await sale.json()).toMatchObject({
    amountCents: 30030,
    realizedGainCents: 0,
    nextQuoteCents: 10000,
  });
  expect(
    await fixture.first(
      "SELECT cash_balance_cents FROM competition_members WHERE competition_id='a' AND user_id='alice'",
    ),
  ).toEqual({ cash_balance_cents: 1000000 });
  expect(
    await fixture.first(
      "SELECT shares_bought,shares_sold FROM period_player_demand WHERE competition_id='a' AND market_period_id='p-a' AND player_id='qb'",
    ),
  ).toEqual({ shares_bought: 3, shares_sold: 3 });
  expect(
    await fixture.first(
      "SELECT price_per_share_cents,total_amount_cents FROM trades WHERE competition_id='a' AND trade_type='BUY' AND quantity=2",
    ),
  ).toEqual({ price_per_share_cents: 10005, total_amount_cents: 20010 });
  expect(
    await reconcileMember(fixture.db, { competitionId: 'a', userId: 'alice' }),
  ).toEqual({ cash: [{ difference_cents: 0 }], holdingDifferences: [] });
});

it('stops a trade that would cost more than its preview', async () => {
  fixture = await live();
  await trade('buy', 1);
  // The preview showed 20010 before another purchase moved the price.
  const stale = await trade('buy', 2, { limitAmountCents: 20010 });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { code: 'PRICE_CHANGED' },
  });
  // A sale's limit is the least it may return.
  expect((await trade('sell', 1, { limitAmountCents: 10010 })).status).toBe(
    409,
  );
  const sale = await trade('sell', 1, { limitAmountCents: 10000 });
  expect(await sale.json()).toMatchObject({ amountCents: 10000 });
  expect((await trade('buy', 1, { limitAmountCents: 9999 })).status).toBe(409);
  expect(
    await fixture.first(
      "SELECT COUNT(*) n FROM trades WHERE competition_id='a'",
    ),
  ).toEqual({ n: 2 });
});

it('stops at the weekly limit and shows the live price without net shares', async () => {
  fixture = await live();
  // The price reaches the 15% weekly limit (11500) at 150 net shares.
  // Settings are append-only; this disposable database relaxes the limits.
  await fixture.run('DROP TRIGGER competition_settings_no_update');
  await fixture.run(
    "UPDATE competition_settings SET maximum_shares_per_player=1000,maximum_concentration=1 WHERE competition_id='a'",
  );
  const preview = await request('competitions/a/trades/preview', {
    side: 'BUY',
    playerId: 'qb',
    priceVersionId: 'v-a',
    quantity: 60,
  });
  expect(await preview.json()).toMatchObject({ amountCents: 617700 });
  await trade('buy', 60);
  const market = (await (await request('competitions/a/market')).json()) as {
    formulaVersion: string;
    prices: Record<string, unknown>[];
  };
  expect(market.formulaVersion).toBe('fpm-v2');
  const qb = market.prices.find((p) => p.playerId === 'qb')!;
  expect(qb).toMatchObject({ priceCents: 10600, openingPriceCents: 10000 });
  expect(qb).not.toHaveProperty('liveNet');
  expect(qb).not.toHaveProperty('liveOpening');
  expect(market.prices.find((p) => p.playerId === 'rb')).toMatchObject({
    priceCents: 10000,
  });
  // The ticker lists the moved player only, by its live price, with his
  // team's stored name in place of its ID.
  await fixture.run("UPDATE players SET team='101' WHERE id='qb'");
  await fixture.run(
    "INSERT INTO team_names(league,team_id,name,updated_at) SELECT league,'101','Lakeside',1 FROM competitions WHERE id='a'",
  );
  const ticker = await (await request('competitions/a/ticker')).json();
  expect(ticker).toEqual({
    competitionId: 'a',
    week: 1,
    positions: [
      {
        position: 'QB',
        movers: [
          {
            playerId: 'qb',
            name: 'Test qb',
            team: 'Lakeside',
            priceCents: 10600,
            changePercent: 6,
          },
        ],
      },
    ],
  });
}, 20000);

it('keeps fixed-price weeks at the published price in the database', async () => {
  fixture = await tradingDatabase({ priceCents: 10000, playerIds: ['qb'] });
  const insert = (id: string, total: number) =>
    fixture.run(
      `INSERT INTO trades(id,competition_id,market_period_id,user_id,player_id,price_version_id,trade_type,quantity,
      price_per_share_cents,total_amount_cents,cost_basis_delta_cents,idempotency_key,request_fingerprint,response_json)
      VALUES(?,'a','p-a','alice','qb','v-a','BUY',2,?,?,?,?,?,'{}')`,
      id,
      Math.floor((2 * total + 2) / 4),
      total,
      total,
      id,
      'f'.repeat(64),
    );
  await expect(insert('moved', 20010)).rejects.toThrow(
    /does not match the published price/,
  );
  // The stored price must be the rounded average.
  await expect(
    fixture.run(
      `INSERT INTO trades(id,competition_id,market_period_id,user_id,player_id,price_version_id,trade_type,quantity,
      price_per_share_cents,total_amount_cents,cost_basis_delta_cents,idempotency_key,request_fingerprint,response_json)
      VALUES('wrong','a','p-a','alice','qb','v-a','BUY',2,9000,20000,20000,'wrong',?,'{}')`,
      'f'.repeat(64),
    ),
  ).rejects.toThrow(/CHECK/);
  const preview = await request('competitions/a/trades/preview', {
    side: 'BUY',
    playerId: 'qb',
    priceVersionId: 'v-a',
    quantity: 2,
  });
  expect(await preview.json()).toMatchObject({
    livePricing: false,
    amountCents: 20000,
    nextQuoteCents: 10000,
  });
});

it('settles a live week from its closing price without a second demand step', async () => {
  const f = await settlementDatabase(1, { formulaVersion: 'fpm-v2' });
  fixture = f;
  const bought = await request('competitions/a/trades/buy', {
    playerId,
    priceVersionId: 'v-a',
    quantity: 5,
    idempotencyKey: crypto.randomUUID(),
  });
  // 7000 + 7007 + 7014 + 7021 + 7028.
  expect(await bought.json()).toMatchObject({ amountCents: 35070 });
  await f.lock();
  await prepareSettlement(f.db, 'a', 'p-a', 1);
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  const price = preview.result.prices[0] as unknown as Record<
    string,
    number | string
  >;
  expect(price).toMatchObject({
    formulaVersion: 'fpm-v2',
    closingPriceCents: 7035,
    sharesBought: 5,
    demand: 0.025,
  });
  const fundamental = 0.75 * 70.35 + 0.25 * Number(price.targetPrice);
  expect(price.unrestrictedPrice).toBeCloseTo(fundamental, 10);
  expect(price.finalPriceCents).toBe(Math.round(fundamental * 100));
});

it('settles a fixed week by its own formula and opens the next with the new settings', async () => {
  const f = await settlementDatabase();
  fixture = f;
  await request('competitions/a/trades/buy', {
    playerId,
    priceVersionId: 'v-a',
    quantity: 5,
    idempotencyKey: crypto.randomUUID(),
  });
  await f.run(
    "INSERT INTO competition_settings(competition_id,version,formula_version) VALUES('a',2,'fpm-v2')",
  );
  await f.run("UPDATE competitions SET active_settings_version=2 WHERE id='a'");
  const preview = await (async () => {
    await f.lock();
    return prepareSettlement(f.db, 'a', 'p-a');
  })();
  expect(preview.result.prices[0]).toMatchObject({
    formulaVersion: 'fpm-v1',
    finalPriceCents: 7035,
  });
  const published = await request(
    `admin/competitions/a/market/previews/${preview.id}/publish`,
    { reason: 'Reviewed exact weekly preview' },
  );
  expect(await published.json()).toMatchObject({ status: 'PUBLISHED' });
  expect(
    await f.first(
      'SELECT settings_version FROM market_periods WHERE id=?',
      `next:${preview.id}`,
    ),
  ).toEqual({ settings_version: 2 });
});

it('returns the price path without share counts', async () => {
  fixture = await live();
  await trade('buy', 2);
  await trade('sell', 1);
  const response = await request('competitions/a/players/qb/prices');
  const body = (await response.json()) as {
    playerId: string;
    points: { t: number; priceCents: number }[];
  };
  expect(body.playerId).toBe('qb');
  expect(body.points.map((p) => p.priceCents)).toEqual([10000, 10020, 10010]);
  expect(JSON.stringify(body)).not.toMatch(/shares|net/i);
  expect((await request('competitions/a/players/missing/prices')).status).toBe(
    404,
  );
});
