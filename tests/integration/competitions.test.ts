import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { app, type AppBindings } from '../../src/worker/app';
import { createSession, hash } from '../../src/worker/auth/security';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  f = await tradingDatabase();
  await f.run("UPDATE users SET role='admin' WHERE id='alice'");
  // D27 allows one NFL competition per season; keep the helper's two
  // isolation competitions out of the way of the creation route. The league
  // is fixed once a competition exists, so this fixture lifts that guard.
  await f.run('DROP TRIGGER competition_league_fixed');
  await f.run("UPDATE competitions SET league='TEST' WHERE id IN ('a','b')");
  await f.run(
    "INSERT INTO players(id,external_player_id,display_name,position,status) VALUES('nflverse:te','te','Tight End','TE','ACTIVE'),('nflverse:k','k','Kicker','K','ACTIVE'),('nflverse:cut','cut','Released Back','RB','RELEASED')",
  );
});
afterEach(async () => {
  await f?.close();
});
async function call(path: string, body?: unknown, token = f.session.token) {
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  return app.request(
    `http://localhost/api/admin/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        Cookie: `__Host-fpm_session=${token}`,
        'X-CSRF-Token': await hash(`csrf:${token}`),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
const create = {
  name: 'NFL market',
  description: 'One portfolio across NFL seasons.',
  season: 2026,
  startsAt: 1,
  percentileBp: 2500,
  minimumPopulation: 50,
};

it('creates one draft NFL competition per season with default pricing', async () => {
  const response = await call('competitions', create);
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect(id).toMatch(/^nfl-2026-[0-9a-f]{8}$/);
  expect(
    await f.first(
      'SELECT status,league,continuous,ends_at,active_settings_version,current_period_id FROM competitions WHERE id=?',
      id,
    ),
  ).toEqual({
    status: 'DRAFT',
    league: 'NFL',
    continuous: 0,
    ends_at: 9007199254740991,
    active_settings_version: 1,
    current_period_id: null,
  });
  const settings = (await (
    await call(`competitions/${id}/settings`)
  ).json()) as {
    competition: Record<string, unknown>;
    versions: Record<string, unknown>[];
  };
  expect(settings.competition).toMatchObject({
    status: 'DRAFT',
    activeVersion: 1,
    initialized: false,
    poolSize: 0,
    quoteMethod: 'FALLBACK',
    quoteCents: 1000000,
  });
  // Pricing and trading limits are the published defaults.
  expect(settings.versions).toEqual([
    expect.objectContaining({
      version: 1,
      percentileBp: 2500,
      minimumPopulation: 50,
      fallbackCents: 1000000,
      basePriceCents: 1000,
      minimumPriceCents: 500,
      maximumPriceCents: null, // D34
      maximumShares: 50,
      formulaVersion: 'fpm-v2',
    }),
  ]);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM audit_logs WHERE action='COMPETITION_CREATED' AND competition_id=?",
      id,
    ),
  ).toEqual({ n: 1 });
  // Pricing fields are not accepted.
  expect(
    (await call('competitions', { ...create, basePriceCents: 2000 })).status,
  ).toBe(400);
  // D27: one competition per league and season.
  const duplicate = await call('competitions', create);
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({
    error: { code: 'COMPETITION_EXISTS' },
  });
});

it('builds the draft pool from eligible imported players only', async () => {
  const { id } = (await (await call('competitions', create)).json()) as {
    id: string;
  };
  expect(
    await (
      await call(`competitions/${id}/pool/add`, {
        playerIds: ['qb', 'rb', 'nflverse:te', 'qb'],
      })
    ).json(),
  ).toEqual({ poolSize: 3 });
  // Kickers, released players and unknown IDs reject the whole request.
  for (const playerId of ['nflverse:k', 'nflverse:cut', 'missing'])
    expect(
      await (
        await call(`competitions/${id}/pool/add`, { playerIds: [playerId] })
      ).json(),
    ).toMatchObject({ error: { code: 'PLAYER_INELIGIBLE' } });
  expect(
    await (
      await call(`competitions/${id}/pool/remove`, { playerIds: ['rb'] })
    ).json(),
  ).toEqual({ poolSize: 2 });
  // The market search lists draft candidates outside the pool.
  const search = (await (
    await call(`competitions/${id}/market/players?search=r`)
  ).json()) as { candidates: { playerId: string }[] };
  expect(search.candidates.map((p) => p.playerId)).toEqual(['rb']);
  // An initialized competition's pool is frozen.
  expect(
    await (
      await call('competitions/a/pool/add', { playerIds: ['nflverse:te'] })
    ).json(),
  ).toMatchObject({ error: { code: 'POOL_FROZEN' } });
});

it('versions starting-cash changes and keeps the rest of the settings', async () => {
  // Settings are checked against the league, so give a back its real one.
  await f.run("UPDATE competitions SET league='NFL' WHERE id='a'");
  const before = await f.first(
    "SELECT active_settings_version AS v FROM competitions WHERE id='a'",
  );
  const version = Number(before!.v);
  const change = {
    expectedVersion: version,
    percentileBp: 1000,
    minimumPopulation: 1,
    reason: 'Smaller field this season',
  };
  expect(await (await call('competitions/a/settings', change)).json()).toEqual({
    version: version + 1,
  });
  const rows = await f.db
    .prepare(
      "SELECT version,starting_cash_percentile_bp AS bp,starting_cash_minimum_population AS pop,base_price_cents,fantasy_scoring_json,performance_weights_json FROM competition_settings WHERE competition_id='a' ORDER BY version",
    )
    .all<Record<string, unknown>>();
  const [old, next] = rows.results.slice(-2);
  expect(next).toMatchObject({ version: version + 1, bp: 1000, pop: 1 });
  expect(next!.base_price_cents).toBe(old!.base_price_cents);
  expect(next!.fantasy_scoring_json).toBe(old!.fantasy_scoring_json);
  expect(next!.performance_weights_json).toBe('[0.5,0.3,0.2]');
  // Market periods keep the version they froze.
  expect(
    await f.first(
      "SELECT settings_version FROM market_periods WHERE competition_id='a' AND status='OPEN'",
    ),
  ).toEqual({ settings_version: version });
  // A stale or unchanged request is rejected.
  expect(
    await (await call('competitions/a/settings', change)).json(),
  ).toMatchObject({ error: { code: 'SETTINGS_CHANGED' } });
  expect(
    await (
      await call('competitions/a/settings', {
        ...change,
        expectedVersion: version + 1,
      })
    ).json(),
  ).toMatchObject({ error: { code: 'SETTINGS_UNCHANGED' } });
  expect(
    await f.first(
      "SELECT details_json FROM audit_logs WHERE action='SETTINGS_CHANGED'",
    ),
  ).toBeTruthy();
});

it('requires an administrator session for every route', async () => {
  const bob = await createSession(f.db, 'bob');
  for (const [path, body] of [
    ['competitions', create],
    ['competitions/a/settings', undefined],
    [
      'competitions/a/settings',
      {
        expectedVersion: 1,
        percentileBp: 1,
        minimumPopulation: 1,
        reason: 'x',
      },
    ],
    ['competitions/a/pool/add', { playerIds: ['qb'] }],
  ] as const)
    expect((await call(path, body, bob.token)).status).toBe(403);
  expect(
    await f.first("SELECT COUNT(*) n FROM competitions WHERE id LIKE 'nfl-%'"),
  ).toEqual({ n: 0 });
});

it('shows administrators any member portfolio, orders and trades', async () => {
  const detail = await (await call('competitions/b/members/bob/detail')).json();
  expect(detail).toMatchObject({
    member: { userId: 'bob', username: 'bob_fpm', isSim: 0, status: 'ACTIVE' },
    portfolio: { totalValueCents: 1000000, holdings: [] },
    portfolioError: null,
    orders: [],
    trades: [],
  });
  expect((await call('competitions/a/members/bob/detail')).status).toBe(404);
  // Members cannot read another member's detail.
  await f.run("UPDATE users SET role='user' WHERE id='alice'");
  expect((await call('competitions/b/members/bob/detail')).status).toBe(403);
});
