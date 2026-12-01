import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  importWeek,
  playerId,
  settlementDatabase,
} from '../helpers/settlement-database';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';
import {
  storeSchedule,
  type Schedule,
} from '../../src/worker/settlement/schedule';
import { openNextSeason } from '../../src/worker/settlement/season';
import { runMarketJobs } from '../../src/worker/settlement/jobs';
import { app, type AppBindings } from '../../src/worker/app';
import { hash } from '../../src/worker/auth/security';

let f: Awaited<ReturnType<typeof settlementDatabase>>;
beforeEach(async () => {
  f = await settlementDatabase(18, { continuous: true });
});
afterEach(async () => {
  await f?.close();
});
async function call(path: string, body?: unknown) {
  const env: AppBindings = {
    DB: f.db,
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
        Cookie: `__Host-fpm_session=${f.session.token}`,
        'X-CSRF-Token': await hash(`csrf:${f.session.token}`),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
async function finishSeason() {
  const trade = await call('competitions/a/trades/buy', {
    playerId,
    priceVersionId: 'v-a',
    quantity: 4,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(await trade.json()).toMatchObject({ allowed: true });
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(preview.status).toBe('READY');
  expect(preview.result.next).toBeNull();
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Week 18 reviewed');
  return preview;
}
function nextSchedule(kickoff: number, status: 'SCHEDULED' | 'FINAL') {
  return {
    season: 2027,
    retrievedAt: new Date().toISOString(),
    source: 'https://example.test/schedule',
    complete: true,
    games: [
      {
        id: '2027_01_PIT_NYJ',
        week: 1,
        homeTeam: 'NYJ',
        awayTeam: 'PIT',
        kickoffAt: new Date(kickoff).toISOString(),
        status,
      },
      {
        id: '2027_02_PIT_NYJ',
        week: 2,
        homeTeam: 'NYJ',
        awayTeam: 'PIT',
        kickoffAt: new Date(Date.now() + 9 * 86400000).toISOString(),
        status: 'SCHEDULED',
      },
    ],
  } satisfies Schedule;
}

it('enters the offseason after week 18 instead of completing', async () => {
  const preview = await finishSeason();
  expect(
    await f.first(
      "SELECT status,season,current_period_id,active_price_version_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({
    status: 'ACTIVE',
    season: 2026,
    current_period_id: 'p-a',
    active_price_version_id: `price:${preview.id}`,
  });
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM market_periods WHERE competition_id='a'",
    ),
  ).toEqual({ n: 1 });
  const market = (await (await call('competitions/a/market')).json()) as {
    status: string;
    season: number;
    priceVersionId: string;
  };
  expect(market).toMatchObject({
    status: 'OFFSEASON',
    season: 2026,
    priceVersionId: `price:${preview.id}`,
  });
  const trade = await call('competitions/a/trades/buy', {
    playerId,
    priceVersionId: `price:${preview.id}`,
    quantity: 1,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(await trade.json()).toHaveProperty('error');
  // The administrator overview explains why the next season cannot open yet.
  expect(
    await (await call('admin/competitions/a/market/overview')).json(),
  ).toMatchObject({
    offseason: true,
    period: { season: 2026, week: 18, status: 'COMPLETED' },
    nextSeason: { season: 2027, ready: false, code: 'SCHEDULE_REQUIRED' },
  });
  await runMarketJobs(f.db);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM market_periods WHERE competition_id='a'",
    ),
  ).toEqual({ n: 1 });
  await expect(
    openNextSeason(f.db, 'a', 2027, 'alice', 'Open 2027'),
  ).rejects.toMatchObject({ code: 'SCHEDULE_REQUIRED' });
  await expect(
    f.run("UPDATE competitions SET continuous=0 WHERE id='a'"),
  ).rejects.toThrow(/continuous competition has no end time|format is frozen/);
});

it('opens the next season with carried holdings and settles across seasons', async () => {
  // A member admitted before every period, so full-period windows apply even
  // though the test backdates the 2027 period.
  await f.run(
    "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject) VALUES('carol','carol@example.test','Carol','carol_fpm','test','carol')",
  );
  await f.run(
    "INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents,joined_at) SELECT 'm-carol','a','carol',settings_version,starting_cash_cents,1 FROM starting_cash_quotes WHERE competition_id='a'",
  );
  const final = await finishSeason();
  await storeSchedule(
    f.db,
    nextSchedule(Date.now() + 2 * 86400000, 'SCHEDULED'),
  );
  expect(
    await (await call('admin/competitions/a/market/overview')).json(),
  ).toMatchObject({
    offseason: true,
    nextSeason: { season: 2027, ready: true, code: null },
  });
  await expect(
    openNextSeason(f.db, 'a', 2027, 'bob', 'Not an administrator'),
  ).rejects.toThrow(/market_inputs_current/);
  const response = await call('admin/competitions/a/market/next-season', {
    season: 2027,
    reason: 'Open the 2027 season',
  });
  expect(await response.json()).toEqual({
    periodId: 'season:a:2027',
    season: 2027,
    status: 'OPEN',
  });
  expect(await openNextSeason(f.db, 'a', 2027, 'alice', 'Retry')).toEqual({
    periodId: 'season:a:2027',
    season: 2027,
    status: 'OPEN',
  });
  expect(
    await (await call('admin/competitions/a/market/overview')).json(),
  ).toMatchObject({
    offseason: false,
    nextSeason: null,
    period: { season: 2027, week: 1, status: 'OPEN' },
  });
  expect(
    await f.first(
      "SELECT season,current_period_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({ season: 2027, current_period_id: 'season:a:2027' });
  expect(
    await f.first(
      "SELECT period_number,season,week,status,opening_price_version_id FROM market_periods WHERE id='season:a:2027'",
    ),
  ).toEqual({
    period_number: 2,
    season: 2027,
    week: 1,
    status: 'OPEN',
    opening_price_version_id: `price:${final.id}`,
  });
  expect(
    await f.first(
      "SELECT quantity FROM period_opening_ownership WHERE market_period_id='season:a:2027'",
    ),
  ).toEqual({ quantity: 4 });
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM audit_logs WHERE action='SEASON_OPENED'",
    ),
  ).toEqual({ n: 1 });

  // Simulate week 1 having finished: backdate the period, as the fixture's lock()
  // does, to a kickoff after week 18's and over a week ago so Tuesday publication is open.
  const kickoff = Date.now() - 7.5 * 86400000;
  await f.run(
    "UPDATE market_periods SET opens_at=?,closes_at=?,status='LOCKED' WHERE id='season:a:2027'",
    kickoff - 86400000,
    kickoff,
  );
  await storeSchedule(f.db, nextSchedule(kickoff, 'FINAL'));
  await importWeek(f.db, 2027, 1, kickoff);
  const preview = await prepareSettlement(f.db, 'a', 'season:a:2027');
  expect(preview.status).toBe('READY');
  expect(preview.result.prices[0]!.observations.map((o) => o.season)).toEqual([
    2027, 2026, 2025,
  ]);
  expect(preview.result.prices[0]).toMatchObject({
    startingSharesOutstanding: 4,
  });
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Week 1 reviewed');
  expect(
    await f.first(
      'SELECT season,week,period_number FROM market_periods WHERE id=?',
      `next:${preview.id}`,
    ),
  ).toEqual({ season: 2027, week: 2, period_number: 3 });

  // D22: season-to-date starts from the value entering 2027, which is the
  // 2026 week-18 settlement; the overall ranking keeps total value.
  const week18 = await f.first(
    "SELECT total_portfolio_value_cents AS cents FROM portfolio_snapshots WHERE price_version_id=? AND user_id='carol'",
    `price:${final.id}`,
  );
  const seasonToDate = (await (
    await call('competitions/a/leaderboard?window=season-to-date')
  ).json()) as {
    season: number;
    week: number;
    rows: { userId: string; baselinePeriod: number; baselineCents: number }[];
  };
  expect(seasonToDate).toMatchObject({ season: 2027, week: 1, period: 2 });
  expect(seasonToDate.rows.find((r) => r.userId === 'carol')).toMatchObject({
    baselinePeriod: 1,
    baselineCents: week18!.cents,
  });
  // Alice's admission is after the backdated 2027 opening.
  expect(seasonToDate.rows.find((r) => r.userId === 'alice')).toMatchObject({
    unavailableReason: 'JOINED_DURING_WINDOW',
  });
  expect(
    await (await call('competitions/a/leaderboard?window=season')).json(),
  ).toMatchObject({
    rows: [
      { userId: 'alice', rank: 1, baselineCents: 1000000 },
      { userId: 'carol', rank: 2, baselineCents: 1000000 },
    ],
  });
});

it('keeps continuous competitions open-ended and seasons sequential', async () => {
  await expect(
    f.run("UPDATE competitions SET ends_at=1 WHERE id='a'"),
  ).rejects.toThrow(/no end time/);
  await expect(
    f.run("UPDATE competitions SET status='COMPLETED' WHERE id='a'"),
  ).rejects.toThrow(/offseason/);
  await expect(
    f.run("UPDATE competitions SET season=2027 WHERE id='a'"),
  ).rejects.toThrow(/season advances/);
  await expect(
    f.run("UPDATE competitions SET season=2027 WHERE id='b'"),
  ).rejects.toThrow(/season advances/);
  await expect(
    f.run(
      "INSERT INTO competitions(id,name,season,starts_at,ends_at,continuous) VALUES('c','Continuous',2026,1,2,1)",
    ),
  ).rejects.toThrow(/no end time/);
  await expect(
    openNextSeason(f.db, 'b', 2027, 'alice', 'Season competition'),
  ).rejects.toMatchObject({ code: 'OFFSEASON_REQUIRED' });
});
