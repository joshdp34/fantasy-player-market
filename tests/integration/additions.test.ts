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
import { readMarketState } from '../../src/worker/settlement/inputs';
import { addMarketPlayer } from '../../src/worker/settlement/players';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { app, type AppBindings } from '../../src/worker/app';
import { hash } from '../../src/worker/auth/security';
import {
  completeImport,
  registerImport,
  sha256,
  stageChunk,
} from '../../src/worker/imports/service';
import type {
  ImportManifest,
  ImportRecord,
} from '../../src/shared/import-contract';

const rookie = 'nflverse:rookie-qb';
let f: Awaited<ReturnType<typeof settlementDatabase>>;
beforeEach(async () => {
  f = await settlementDatabase();
  await f.run(
    "INSERT INTO players(id,external_player_id,display_name,position,status) VALUES(?,'rookie-qb','Rookie Passer','QB','ACTIVE'),('nflverse:rookie-te','rookie-te','Rookie End','TE','ACTIVE'),('nflverse:cut','cut','Released Back','RB','RELEASED')",
    rookie,
  );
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
/** A newer manual revision of the current week's import. */
async function revisedImport(change: (record: ImportRecord) => ImportRecord) {
  const source = await f.first(
    'SELECT manifest_json FROM data_imports WHERE id=?',
    f.currentImport,
  );
  const row = await f.first(
    'SELECT body_json FROM import_records WHERE import_id=?',
    f.currentImport,
  );
  const body = JSON.stringify({
    records: [change(JSON.parse(String(row!.body_json)) as ImportRecord)],
  });
  const manifest = {
    ...JSON.parse(String(source!.manifest_json)),
    mode: 'MANUAL',
    retrievedAt: new Date(Date.now() - 1000).toISOString(),
    chunks: [
      {
        sha256: await sha256(body),
        bytes: new TextEncoder().encode(body).byteLength,
        rows: 1,
      },
    ],
  } as ImportManifest;
  const result = await registerImport(f.db, manifest);
  await stageChunk(f.db, result.id, 0, body);
  await completeImport(f.db, result.id, 'test');
}

it('lists eligible candidates and requested additions for administrators', async () => {
  const search = async (term: string) =>
    (await (
      await call(
        `admin/competitions/a/market/players?search=${encodeURIComponent(term)}`,
      )
    ).json()) as { additions: unknown[]; candidates: { playerId: string }[] };
  expect(await search('')).toEqual({ additions: [], candidates: [] });
  // Released players and players already in the pool are not candidates.
  expect((await search('Rookie')).candidates.map((p) => p.playerId)).toEqual([
    'nflverse:rookie-te',
    rookie,
  ]);
  expect((await search('Released')).candidates).toEqual([]);
  // LIKE wildcards are matched literally.
  expect((await search('%')).candidates).toEqual([]);
  await call('admin/competitions/a/market/players', {
    playerId: rookie,
    reason: 'Drafted quarterback',
  });
  const after = await search('Rookie');
  expect(after.candidates.map((p) => p.playerId)).toEqual([
    'nflverse:rookie-te',
  ]);
  expect(after.additions).toEqual([
    expect.objectContaining({
      playerId: rookie,
      name: 'Rookie Passer',
      position: 'QB',
      status: 'PENDING',
      entrySeason: null,
      reason: 'Drafted quarterback',
    }),
  ]);
  expect(
    await (await call('admin/competitions/a/market/overview')).json(),
  ).toMatchObject({ canAddPlayers: true, offseason: false, nextSeason: null });
});

it('prices an addition at the next settlement at its position median, then requires its games', async () => {
  const response = await call('admin/competitions/a/market/players', {
    playerId: rookie,
    reason: 'Drafted quarterback',
  });
  expect(await response.json()).toEqual({
    playerId: rookie,
    status: 'PENDING',
  });
  expect(await addMarketPlayer(f.db, 'a', rookie, 'alice', 'Retry')).toEqual({
    playerId: rookie,
    status: 'PENDING',
  });
  // No price yet: the player is not listed and cannot be traded.
  const market = (await (await call('competitions/a/market')).json()) as {
    prices: { playerId: string }[];
  };
  expect(market.prices.map((p) => p.playerId)).toEqual([playerId]);
  const trade = await call('competitions/a/trades/buy', {
    playerId: rookie,
    priceVersionId: 'v-a',
    quantity: 1,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(await trade.json()).toHaveProperty('error');

  // The rookie has no record in the week-1 import; entry needs none.
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(preview.status).toBe('READY');
  const entry = preview.result.prices.find((p) => p.playerId === rookie)!;
  const existing = preview.result.prices.find((p) => p.playerId === playerId)!;
  expect(entry).toMatchObject({
    kind: 'MEDIAN_ENTRY',
    position: 'QB',
    cohort: [{ playerId, priceCents: 7000 }],
    finalPriceCents: 7000,
    startingSharesOutstanding: 0,
    observations: [],
  });
  // The existing player keeps the ordinary weekly update.
  expect(existing).not.toHaveProperty('kind');
  expect(existing.observations.length).toBeGreaterThan(0);
  expect(preview.result.additions).toEqual([rookie]);
  // The review read adds names for the administrator screen.
  expect(
    await (
      await call(`admin/competitions/a/market/previews/${preview.id}`)
    ).json(),
  ).toMatchObject({
    id: preview.id,
    status: 'READY',
    players: { [rookie]: 'Rookie Passer' },
    usernames: { alice: 'alice_fpm' },
  });
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Week 1 reviewed');
  const next = `next:${preview.id}`;
  expect(
    await f.first(
      'SELECT entry_period_id,entry_season,entry_week FROM player_additions WHERE player_id=?',
      rookie,
    ),
  ).toEqual({ entry_period_id: 'p-a', entry_season: 2026, entry_week: 1 });
  expect(
    await f.first(
      'SELECT quantity FROM period_opening_ownership WHERE market_period_id=? AND player_id=?',
      next,
      rookie,
    ),
  ).toEqual({ quantity: 0 });
  const priced = (await (await call('competitions/a/market')).json()) as {
    prices: { playerId: string; priceCents: number }[];
  };
  expect(priced.prices.find((p) => p.playerId === rookie)).toMatchObject({
    priceCents: 7000,
  });
  expect(
    await (
      await call('competitions/a/trades/buy', {
        playerId: rookie,
        priceVersionId: `price:${preview.id}`,
        quantity: 1,
        idempotencyKey: crypto.randomUUID(),
      })
    ).json(),
  ).toMatchObject({ allowed: true });
  await expect(
    f.run('UPDATE player_additions SET entry_week=2 WHERE player_id=?', rookie),
  ).rejects.toThrow(/immutable/);

  // Week 2 requires the entered rookie's evidence; missing records block it.
  const kickoff = Date.now() - 7.5 * 86400000;
  await f.run(
    "UPDATE market_periods SET opens_at=?,closes_at=?,status='LOCKED' WHERE id=?",
    kickoff - 86400000,
    kickoff,
    next,
  );
  await storeSchedule(f.db, {
    ...f.schedule,
    retrievedAt: new Date().toISOString(),
    games: [
      f.schedule.games[0]!,
      {
        ...f.schedule.games[1]!,
        kickoffAt: new Date(kickoff).toISOString(),
        status: 'FINAL',
      },
    ],
  });
  await importWeek(f.db, 2026, 2, kickoff);
  await expect(prepareSettlement(f.db, 'a', next)).rejects.toThrow(/rookie-qb/);
});

it('blocks entry when no buy-eligible player at the position has a price', async () => {
  await addMarketPlayer(f.db, 'a', 'nflverse:rookie-te', 'alice', 'Tight end');
  await f.lock();
  await expect(prepareSettlement(f.db, 'a', 'p-a')).rejects.toMatchObject({
    code: 'POSITION_COHORT_EMPTY',
  });
});

it('applies a position change from the first settled game at the new position', async () => {
  // The import also updates the players projection; the frozen pool does not move.
  await revisedImport((record) => ({
    ...record,
    player: { ...record.player, position: 'WR' },
  }));
  expect(
    (await readMarketState(f.db, 'a', 'p-a')).state.pool[0]!.position,
  ).toBe('QB');
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(preview.result.positionChanges).toEqual([
    { playerId, position: 'WR' },
  ]);
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Week 1 reviewed');
  expect(
    await f.first(
      'SELECT position,season,week,price_version_id FROM competition_player_positions WHERE player_id=?',
      playerId,
    ),
  ).toEqual({
    position: 'WR',
    season: 2026,
    week: 1,
    price_version_id: `price:${preview.id}`,
  });
  expect(
    (await readMarketState(f.db, 'a', `next:${preview.id}`)).state.pool[0]!
      .position,
  ).toBe('WR');
  await expect(
    f.run("UPDATE competition_player_positions SET position='QB'"),
  ).rejects.toThrow(/immutable/);
});

it('requires an administrator and an eligible imported player', async () => {
  await expect(
    addMarketPlayer(f.db, 'a', rookie, 'bob', 'Not an administrator'),
  ).rejects.toThrow(/market_inputs_current/);
  await expect(
    addMarketPlayer(f.db, 'a', 'nflverse:missing', 'alice', 'Unknown'),
  ).rejects.toMatchObject({ code: 'PLAYER_NOT_FOUND' });
  await expect(
    addMarketPlayer(f.db, 'a', 'nflverse:cut', 'alice', 'Released'),
  ).rejects.toMatchObject({ code: 'PLAYER_INELIGIBLE' });
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM competition_players WHERE competition_id='a'",
    ),
  ).toEqual({ n: 1 });
});
