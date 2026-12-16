import { afterEach, beforeEach, expect, it } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import { settlementDatabase, playerId } from '../helpers/settlement-database';
import { hash, createSession } from '../../src/worker/auth/security';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';
import { createMembership } from '../../src/worker/db/members';

let f: Awaited<ReturnType<typeof settlementDatabase>>;
beforeEach(async () => {
  f = await settlementDatabase();
});
afterEach(async () => {
  await f?.close();
});
async function call(path: string, body?: unknown, csrf = true) {
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  return app.request(
    `http://localhost/api/competitions/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: 'http://localhost',
        Cookie: `__Host-fpm_session=${f.session.token}`,
        ...(csrf
          ? { 'X-CSRF-Token': await hash(`csrf:${f.session.token}`) }
          : {}),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
async function trade(side: 'buy' | 'sell', quantity: number, version = 'v-a') {
  const response = await call(`a/trades/${side}`, {
    quantity,
    playerId,
    priceVersionId: version,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}
async function publish() {
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Test reviewed');
  return preview;
}
it('values trades and a partial sale at the published version with matching gains', async () => {
  await trade('buy', 5);
  expect(await (await call('a/portfolio')).json()).toMatchObject({
    priceVersionId: 'v-a',
    cashCents: 965000,
    holdingsValueCents: 35000,
    totalValueCents: 1000000,
    totalGainCents: 0,
  });
  const preview = await publish();
  await trade('sell', 2, `price:${preview.id}`);
  const portfolio = await (await call('a/portfolio')).json();
  expect(portfolio).toMatchObject({
    priceVersionId: `price:${preview.id}`,
    cashCents: 979070,
    holdingsValueCents: 21105,
    totalValueCents: 1000175,
    realizedGainCents: 70,
    unrealizedGainCents: 105,
    totalGainCents: 175,
    holdings: [
      {
        quantity: 3,
        basisCents: 21000,
        averageCostCents: 7000,
        priceCents: 7035,
      },
    ],
  });
  expect(await (await call('a/my-portfolio')).json()).toMatchObject({
    totalValueCents: 1000175,
    holdings: [
      { player_id: playerId, quantity: 3, total_cost_basis_cents: 21000 },
    ],
  });
  expect(await (await call('a/portfolio/history')).json()).toMatchObject({
    snapshots: [
      {
        priceVersionId: `price:${preview.id}`,
        cashCents: 965000,
        holdingsValueCents: 35175,
        totalCents: 1000175,
        seasonReturnPercent: 0.0175,
      },
    ],
  });
  await trade('buy', 1, `price:${preview.id}`);
  await trade('sell', 1, `price:${preview.id}`);
  expect(await (await call('a/portfolio')).json()).toMatchObject({
    cashCents: 979070,
    holdingsValueCents: 21105,
    totalValueCents: 1000175,
    realizedGainCents: 96,
    unrealizedGainCents: 79,
    holdings: [{ quantity: 3, basisCents: 21026 }],
  });
});
it('keeps staged values hidden and exposes only completed published activity', async () => {
  await trade('buy', 5);
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(await (await call('a/portfolio')).json()).toMatchObject({
    priceVersionId: 'v-a',
    totalValueCents: 1000000,
  });
  expect(await (await call('a/portfolio/history')).json()).toMatchObject({
    snapshots: [],
  });
  expect(
    (await call(`a/leaderboard?priceVersionId=price:${preview.id}`)).status,
  ).toBe(404);
  expect((await call('a/periods/p-a/activity')).status).toBe(404);
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Reviewed');
  expect(await (await call('a/periods/p-a/activity')).json()).toMatchObject({
    priceVersionId: `price:${preview.id}`,
    players: [
      {
        sharesBought: 5,
        sharesSold: 0,
        netShares: 5,
        volumeShares: 5,
        openingShares: 0,
      },
    ],
  });
  expect((await call(`a/periods/next:${preview.id}/activity`)).status).toBe(
    404,
  );
  expect(await (await call('a/leaderboard')).json()).toMatchObject({
    priceVersionId: `price:${preview.id}`,
    rows: [
      { userId: 'alice', username: 'alice_fpm', rank: 1, totalCents: 1000175 },
    ],
  });
  // D19: public rankings never carry the Google profile name or email.
  const publicRows = await (await call('a/leaderboard')).text();
  expect(publicRows).not.toContain('"Alice"');
  expect(publicRows).not.toContain('alice@example.test');
  expect(
    await (await call('a/leaderboard?window=weekly')).json(),
  ).toMatchObject({
    rows: [{ rank: null, unavailableReason: 'JOINED_DURING_WINDOW' }],
  });
});
it('ranks live values at the market prices during the week (D37)', async () => {
  await f.close();
  f = await settlementDatabase(1, { formulaVersion: 'fpm-v2' });
  await trade('buy', 5);
  const market = (await (await call('a/market')).json()) as {
    prices: {
      playerId: string;
      priceCents: number;
      openingPriceCents: number;
    }[];
  };
  const { priceCents: price, openingPriceCents: opening } = market.prices.find(
    (p) => p.playerId === playerId,
  )!;
  // The purchase moved the live price.
  expect(price).toBeGreaterThan(opening);
  const { cashCents } = (await (await call('a/portfolio')).json()) as {
    cashCents: number;
  };
  const live = await call('a/leaderboard?window=live');
  const text = await live.clone().text();
  expect(await live.json()).toMatchObject({
    window: 'live',
    rows: [
      {
        userId: 'alice',
        rank: 1,
        totalCents: cashCents + 5 * price,
        baselineCents: 1000000,
        unavailableReason: null,
      },
    ],
  });
  // Share counts and demand stay private.
  expect(text).not.toMatch(/quantity|net|opening|shares/i);
  // The published overall ranking does not move with the trade.
  expect(await (await call('a/leaderboard')).json()).toMatchObject({
    rows: [{ totalCents: cashCents + 5 * opening }],
  });
});
it('serves published player research without exposing current demand or staged history', async () => {
  await f.run('UPDATE players SET team=? WHERE id=?', 'PIT', playerId);
  await trade('buy', 5);
  const initial = await call('a/market');
  expect(initial.status, await initial.clone().text()).toBe(200);
  expect(await initial.json()).toMatchObject({
    memberStatus: 'ACTIVE',
    season: 2026,
    week: 1,
    pricing: { weights: [0.5, 0.3, 0.2], minPrice: 5 },
    scoring: { receptions: 0.5 },
    prices: [
      { playerId, priceCents: 7000, closedDemand: null, closedVolume: null },
    ],
  });
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(
    (await call(`a/players/${playerId}?priceVersionId=price:${preview.id}`))
      .status,
  ).toBe(404);
  const old = await call(`a/players/${playerId}`);
  expect(old.status, await old.clone().text()).toBe(200);
  expect(await old.json()).toMatchObject({
    priceVersionId: 'v-a',
    history: [{ period: 0, priceCents: 7000 }],
  });
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Reviewed research');
  const research = await call(`a/players/${playerId}`);
  expect(research.status, await research.clone().text()).toBe(200);
  expect(await research.json()).toMatchObject({
    priceVersionId: `price:${preview.id}`,
    history: [{ period: 0 }, { period: 1, priceCents: 7035 }],
    observations: [
      { observation: { fantasyPoints: 20 }, stats: { passing_yards: 500 } },
      { observation: { fantasyPoints: 20 }, stats: { passing_yards: 500 } },
    ],
    games: [{ awayTeam: 'PIT', homeTeam: 'NYJ', status: 'SCHEDULED' }],
  });
  await trade('buy', 1, `price:${preview.id}`);
  expect(await (await call('a/market')).json()).toMatchObject({
    prices: [{ closedDemand: 0.025, closedVolume: 5, openingShares: 0 }],
  });
  expect(
    await (await call(`a/players/${playerId}?priceVersionId=v-a`)).json(),
  ).toMatchObject({ history: [{ period: 0 }] });
  expect((await call(`a/players/${playerId}?priceVersionId=v-b`)).status).toBe(
    404,
  );
  expect((await call('a/players/missing')).status).toBe(404);
  expect((await call(`a/players/${playerId}?userId=bob`)).status).toBe(400);
  await f.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='alice'",
  );
  expect((await call(`a/players/${playerId}`)).status).toBe(200);
  f.session = await createSession(f.db, 'bob');
  expect((await call('a/market')).status).toBe(404);
  expect((await call(`a/players/${playerId}`)).status).toBe(404);
});
it('paginates only the caller trades without duplicates and reports sale gains', async () => {
  expect((await call('a/trades', undefined, false)).status).toBe(200);
  expect(
    (
      await call(
        'a/trades/preview',
        { playerId, priceVersionId: 'v-a', quantity: 1, side: 'BUY' },
        false,
      )
    ).status,
  ).toBe(403);
  await trade('buy', 2);
  await trade('buy', 1);
  await trade('sell', 1);
  const first = (await (await call('a/trades?limit=2')).json()) as {
    trades: { id: string; side: string; realizedGainCents: number }[];
    nextCursor: string;
  };
  expect(first.trades).toHaveLength(2);
  expect(first.nextCursor).toBeTruthy();
  const second = (await (
    await call(
      `a/trades?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`,
    )
  ).json()) as { trades: { id: string }[]; nextCursor: null };
  expect(second.trades).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(
    new Set([...first.trades, ...second.trades].map((t) => t.id)).size,
  ).toBe(3);
  expect(first.trades.find((t) => t.side === 'SELL')).toMatchObject({
    realizedGainCents: 0,
  });
  expect((await call('a/trades?limit=101')).status).toBe(400);
  expect((await call('a/trades?cursor=broken')).status).toBe(400);
});
it('permits suspended reads, denies outsiders and rejects other-user selectors', async () => {
  await f.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='alice'",
  );
  for (const path of [
    'portfolio',
    'portfolio/history',
    'trades',
    'leaderboard',
  ])
    expect((await call(`a/${path}`)).status).toBe(200);
  expect((await call('a/portfolio?userId=bob')).status).toBe(400);
  expect((await call('a/trades?userId=bob')).status).toBe(400);
  f.session = await createSession(f.db, 'bob');
  for (const path of [
    'portfolio',
    'portfolio/history',
    'trades',
    'leaderboard',
    'periods/p-a/activity',
  ])
    expect((await call(`a/${path}`)).status).toBe(404);
  expect(await (await call('b/portfolio')).json()).toMatchObject({
    cashCents: 1000000,
    holdings: [],
  });
});
it('returns historical standings from the requested published version', async () => {
  const preview = await publish();
  const old = await (await call('a/leaderboard?priceVersionId=v-a')).json();
  expect(old).toMatchObject({
    priceVersionId: 'v-a',
    period: null,
    rows: [{ rank: null, totalCents: null }],
  });
  expect((await call('a/leaderboard?priceVersionId=v-b')).status).toBe(404);
  const current = await (
    await call(
      `a/leaderboard?priceVersionId=price:${preview.id}&window=four-week`,
    )
  ).json();
  expect(current).toMatchObject({
    period: 1,
    rows: [{ rank: null, unavailableReason: 'INCOMPLETE_WINDOW' }],
  });
});
it('calculates five published periods through the API with exact baselines and suspended ties', async () => {
  await createMembership(f.db, { competitionId: 'a', userId: 'bob' });
  await f.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='bob'",
  );
  const opening = Date.now() + 1000;
  await f.run("UPDATE market_periods SET opens_at=? WHERE id='p-a'", opening);
  for (let number = 1; number <= 5; number++) {
    const period = number === 1 ? 'p-a' : `fixture-p${number}`,
      version = `fixture-v${number}`,
      run = `fixture-r${number}`;
    if (number > 1)
      await f.run(
        "INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES(?,'a',?,2026,?,1,?,?,?)",
        period,
        number,
        number,
        opening + number * 100000,
        opening + (number + 1) * 100000,
        `fixture-v${number - 1}`,
      );
    await f.run("UPDATE market_periods SET status='LOCKED' WHERE id=?", period);
    await f.run(
      "UPDATE market_periods SET status='SETTLING' WHERE id=?",
      period,
    );
    await f.run(
      "INSERT INTO settlement_runs(id,competition_id,market_period_id,settings_version,input_fingerprint) VALUES(?,'a',?,1,?)",
      run,
      period,
      await hash(`fixture:${number}`),
    );
    await f.run(
      "INSERT INTO price_versions(id,competition_id,kind,market_period_id,settlement_run_id,settings_version) VALUES(?,'a','SETTLEMENT',?,?,1)",
      version,
      period,
      run,
    );
    const total = [1000000, 1020000, 1030000, 1100000, 1210000][number - 1]!;
    for (const user of ['alice', 'bob'])
      await f.run(
        "INSERT INTO portfolio_snapshots(competition_id,price_version_id,user_id,cash_balance_cents,holdings_value_cents,total_portfolio_value_cents,portfolio_return,leaderboard_rank) VALUES('a',?,?,?,0,?,?,1)",
        version,
        user,
        total,
        total,
        (total - 1000000) / 1000000,
      );
    await f.run(
      "UPDATE price_versions SET status='PUBLISHED',published_at=? WHERE id=?",
      opening + (number + 1) * 100000,
      version,
    );
    await f.run(
      "UPDATE market_periods SET status='COMPLETED' WHERE id=?",
      period,
    );
    await f.run(
      "UPDATE competitions SET active_price_version_id=?,current_period_id=? WHERE id='a'",
      version,
      period,
    );
  }
  const weekly = await (await call('a/leaderboard?window=weekly')).json();
  expect(weekly).toMatchObject({
    priceVersionId: 'fixture-v5',
    rows: [
      { userId: 'alice', rank: 1, baselineCents: 1100000, returnPercent: 10 },
      { userId: 'bob', rank: 1, returnPercent: 10 },
    ],
  });
  expect(
    await (await call('a/leaderboard?window=four-week')).json(),
  ).toMatchObject({
    rows: [
      { baselinePeriod: 1, baselineCents: 1000000, returnPercent: 21 },
      { returnPercent: 21 },
    ],
  });
  expect(
    await (
      await call('a/leaderboard?window=four-week&priceVersionId=fixture-v4')
    ).json(),
  ).toMatchObject({
    period: 4,
    rows: [{ baselinePeriod: 0, returnPercent: 10 }, { returnPercent: 10 }],
  });
  expect(await (await call('a/portfolio/history')).json()).toMatchObject({
    snapshots: [
      { period: 1, totalCents: 1000000 },
      { period: 2, totalCents: 1020000 },
      { period: 3, totalCents: 1030000 },
      { period: 4, totalCents: 1100000 },
      { period: 5, totalCents: 1210000 },
    ],
  });
});

it('ranks overall by current values at the opening prices before any settlement', async () => {
  const body = await (await call('a/leaderboard')).json();
  expect(body).toMatchObject({
    priceVersionId: 'v-a',
    period: null,
    rows: [{ rank: 1, totalCents: 1000000, unavailableReason: null }],
  });
  // Weekly returns still wait for a published settlement.
  expect(
    await (await call('a/leaderboard?window=weekly')).json(),
  ).toMatchObject({
    rows: [{ rank: null, unavailableReason: 'NO_PUBLISHED_SNAPSHOT' }],
  });
});
