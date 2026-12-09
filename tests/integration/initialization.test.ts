import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { importWeek, playerId } from '../helpers/settlement-database';
import {
  prepareInitialization,
  publishInitialization,
} from '../../src/worker/settlement/initialize';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { readMarketState } from '../../src/worker/settlement/inputs';
import {
  initializationInputs,
  initializationPreview,
} from '../../src/worker/settlement/review';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  f = await tradingDatabase({ playerIds: [playerId] });
  await f.run(
    "UPDATE players SET external_player_id='00-0023459' WHERE id=?",
    playerId,
  );
  await f.run("UPDATE users SET role='admin' WHERE id='alice'");
  await f.run(
    "INSERT INTO competitions(id,name,season,starts_at,ends_at) VALUES('c','Draft',2026,1,?)",
    Date.now() + 365 * 86400000,
  );
  await f.run(
    "INSERT INTO competition_settings(competition_id,version) VALUES('c',1)",
  );
  await f.run("UPDATE competitions SET active_settings_version=1 WHERE id='c'");
  await f.run(
    "INSERT INTO competition_players(competition_id,player_id) VALUES('c',?)",
    playerId,
  );
  await storeSchedule(f.db, {
    season: 2026,
    retrievedAt: new Date().toISOString(),
    source: 'https://example.test',
    complete: true,
    games: [
      {
        id: '2026_01_PIT_NYJ',
        week: 1,
        homeTeam: 'NYJ',
        awayTeam: 'PIT',
        kickoffAt: new Date(Date.now() + 2 * 86400000).toISOString(),
        status: 'SCHEDULED',
      },
    ],
  });
});
afterEach(async () => {
  await f?.close();
});
it('publishes immutable initial prices and opening ownership from all preceding weeks', async () => {
  const ids: string[] = [];
  for (let week = 1; week <= 18; week++)
    ids.push(
      await importWeek(
        f.db,
        2025,
        week,
        Date.now() - (400 - week * 7) * 86400000,
      ),
    );
  const preview = await prepareInitialization(f.db, 'c', {
    week: 1,
    historyImportIds: ids,
    noHistory: [],
  });
  expect(preview.result.snapshot.prices[0]!.finalPriceCents).toBe(7000);
  await publishInitialization(
    f.db,
    'c',
    preview.id,
    'alice',
    'Reviewed initialization',
  );
  expect(
    await publishInitialization(f.db, 'c', preview.id, 'alice', 'Retry'),
  ).toEqual({ id: preview.id, status: 'PUBLISHED' });
  expect(
    await f.first("SELECT status FROM market_periods WHERE competition_id='c'"),
  ).toEqual({ status: 'OPEN' });
  expect(
    await f.first(
      "SELECT final_price_cents FROM market_prices WHERE competition_id='c'",
    ),
  ).toEqual({ final_price_cents: 7000 });
  expect(
    await f.first(
      "SELECT quantity FROM period_opening_ownership WHERE competition_id='c'",
    ),
  ).toEqual({ quantity: 0 });
  await expect(
    f.run(
      "UPDATE market_initializations SET first_week=2 WHERE competition_id='c'",
    ),
  ).rejects.toThrow('immutable');
  // Migration 0017: rows keep a small index and the full JSON is in parts.
  const index = JSON.parse(
    String(
      (await f.first(
        "SELECT body_json FROM market_initializations WHERE competition_id='c'",
      ))!.body_json,
    ),
  ) as Record<string, unknown>;
  expect(index.history).toBeUndefined();
  // Parts are keyed by the published preview, so a failed publication
  // leaves nothing another preview could reuse.
  expect(index.stored).toEqual({ parts: 1, owner: `c:${preview.id}` });
  expect(
    JSON.parse(
      String(
        (await f.first(
          'SELECT result_json FROM initialization_previews WHERE id=?',
          preview.id,
        ))!.result_json,
      ),
    ),
  ).toMatchObject({
    playerCount: 1,
    request: { week: 1 },
    stored: { parts: 1 },
  });
  expect(
    (await initializationPreview(f.db, 'c', preview.id)).prices,
  ).toHaveLength(1);
  const market = await readMarketState(f.db, 'c', `first:${preview.id}`);
  expect(market.state.initial.history).toEqual(preview.result.history);
  expect(market.serialized).not.toContain('"history"');
}, 60000);
it('blocks omitted historical weeks and an empty same-position cohort', async () => {
  await expect(
    prepareInitialization(f.db, 'c', {
      week: 1,
      historyImportIds: [],
      noHistory: [],
    }),
  ).rejects.toMatchObject({ code: 'HISTORY_INCOMPLETE' });
  const ids: string[] = [];
  for (let week = 1; week <= 18; week++)
    ids.push(
      await importWeek(
        f.db,
        2025,
        week,
        Date.now() - (400 - week * 7) * 86400000,
      ),
    );
  await expect(
    prepareInitialization(f.db, 'c', {
      week: 1,
      historyImportIds: ids,
      noHistory: [
        {
          playerId,
          reference: 'https://example.test/rookie',
          reason: 'Claimed rookie',
        },
      ],
    }),
  ).rejects.toMatchObject({ code: 'HISTORY_CONTRADICTION' });
}, 60000);
it('adds current-season weeks before a mid-season opening week (D24)', async () => {
  const day = 86400000,
    now = Date.now();
  await storeSchedule(f.db, {
    season: 2026,
    retrievedAt: new Date(now + 1000).toISOString(),
    source: 'https://example.test',
    complete: true,
    games: [1, 2, 3].map((week) => ({
      id: `2026_0${week}_PIT_NYJ`,
      week,
      homeTeam: 'NYJ',
      awayTeam: 'PIT',
      kickoffAt: new Date(now + (week - 3) * 7 * day + 2 * day).toISOString(),
      status: 'SCHEDULED',
    })),
  });
  const previous: string[] = [];
  for (let week = 1; week <= 18; week++)
    previous.push(
      await importWeek(f.db, 2025, week, now - (400 - week * 7) * day),
    );
  const current = [
    await importWeek(f.db, 2026, 1, now - 12 * day),
    await importWeek(f.db, 2026, 2, now - 5 * day),
  ];
  // Opening at week 3 needs 2026 weeks 1 and 2.
  await expect(
    prepareInitialization(f.db, 'c', {
      week: 3,
      historyImportIds: [...previous, current[0]!],
      noHistory: [],
    }),
  ).rejects.toMatchObject({ code: 'HISTORY_INCOMPLETE' });
  // Opening week 3 cannot use a week at or after it.
  await expect(
    prepareInitialization(f.db, 'c', {
      week: 3,
      historyImportIds: [
        ...previous,
        ...current,
        await importWeek(f.db, 2026, 3, now - day),
      ],
      noHistory: [],
    }),
  ).rejects.toMatchObject({ code: 'INVALID_HISTORY' });
  const preview = await prepareInitialization(f.db, 'c', {
    week: 3,
    historyImportIds: [...previous, ...current],
    noHistory: [],
  });
  expect(preview.result.snapshot.seasons).toEqual([2025, 2026]);
  // The two 2026 games are the newest observations.
  expect(
    preview.result.snapshot.prices[0]!.observations.map((o) => o.gameId).slice(
      0,
      2,
    ),
  ).toEqual(['2026_02_PIT_NYJ', '2026_01_PIT_NYJ']);
  const inputs = await initializationInputs(f.db, 'c');
  expect(
    inputs.imports.filter((i) => i.season === 2026).map((i) => i.week),
  ).toEqual([1, 2, 3]);
}, 60000);
it('opens at the current week after its cutoff, locked (D27)', async () => {
  const day = 86400000,
    now = Date.now();
  const store = (kickoffs: number[]) =>
    storeSchedule(f.db, {
      season: 2026,
      retrievedAt: new Date(Date.now() + 1000).toISOString(),
      source: 'https://example.test',
      complete: true,
      games: kickoffs.map((kickoff, i) => ({
        id: `2026_0${i + 1}_PIT_NYJ`,
        week: i + 1,
        homeTeam: 'NYJ',
        awayTeam: 'PIT',
        kickoffAt: new Date(kickoff).toISOString(),
        status: 'SCHEDULED',
      })),
    });
  const ids: string[] = [];
  for (let week = 1; week <= 18; week++)
    ids.push(await importWeek(f.db, 2025, week, now - (400 - week * 7) * day));
  // Week 1 has started and week 2 has not: week 1 is the current week.
  await store([now - day, now + 6 * day]);
  expect(
    (await initializationInputs(f.db, 'c')).weeks.map((w) => [
      w.week,
      w.locked,
    ]),
  ).toEqual([
    [1, true],
    [2, false],
  ]);
  const preview = await prepareInitialization(f.db, 'c', {
    week: 1,
    historyImportIds: ids,
    noHistory: [],
  });
  await publishInitialization(f.db, 'c', preview.id, 'alice', 'Open locked');
  expect(
    await f.first(
      "SELECT status,closes_at-opens_at AS gap FROM market_periods WHERE competition_id='c'",
    ),
  ).toEqual({ status: 'LOCKED', gap: 1 });
}, 60000);
it('refuses a past week that is not the current week', async () => {
  const day = 86400000,
    now = Date.now();
  await storeSchedule(f.db, {
    season: 2026,
    retrievedAt: new Date(now + 1000).toISOString(),
    source: 'https://example.test',
    complete: true,
    games: [1, 2].map((week) => ({
      id: `2026_0${week}_PIT_NYJ`,
      week,
      homeTeam: 'NYJ',
      awayTeam: 'PIT',
      kickoffAt: new Date(now - (3 - week) * day).toISOString(),
      status: 'SCHEDULED',
    })),
  });
  await expect(
    prepareInitialization(f.db, 'c', {
      week: 1,
      historyImportIds: [],
      noHistory: [],
    }),
  ).rejects.toMatchObject({ code: 'INITIALIZATION_UNAVAILABLE' });
});
it('describes initialization inputs and stored previews for administrators', async () => {
  let inputs = await initializationInputs(f.db, 'c');
  expect(inputs).toMatchObject({
    competition: { status: 'DRAFT', season: 2026, initialized: false },
    historySeason: 2025,
    pool: [{ playerId, position: 'QB' }],
    imports: [],
    previews: [],
  });
  expect(inputs.weeks.map((w) => w.week)).toEqual([1]);
  const ids: string[] = [];
  for (let week = 1; week <= 18; week++)
    ids.push(
      await importWeek(
        f.db,
        2025,
        week,
        Date.now() - (400 - week * 7) * 86400000,
      ),
    );
  // A newer revision of week 3 replaces the older one in the selection.
  const newer = await importWeek(f.db, 2025, 3, Date.now() - 1000);
  inputs = await initializationInputs(f.db, 'c');
  expect(inputs.imports).toHaveLength(18);
  expect(inputs.imports.find((i) => i.week === 3)!.id).toBe(newer);
  const preview = await prepareInitialization(f.db, 'c', {
    week: 1,
    historyImportIds: inputs.imports.map((i) => String(i.id)),
    noHistory: [],
  });
  expect((await initializationInputs(f.db, 'c')).previews).toEqual([
    expect.objectContaining({ id: preview.id, week: 1, playerCount: 1 }),
  ]);
  const summary = await initializationPreview(f.db, 'c', preview.id);
  expect(summary).toMatchObject({
    id: preview.id,
    published: false,
    otherPublished: false,
    week: 1,
    positionalMedians: [{ position: 'QB', cohortSize: 1 }],
    prices: [{ playerId, position: 'QB', finalPriceCents: 7000 }],
  });
  expect(summary.prices[0]!.observations).toBeGreaterThan(0);
  await publishInitialization(f.db, 'c', preview.id, 'alice', 'Reviewed');
  expect(await initializationPreview(f.db, 'c', preview.id)).toMatchObject({
    published: true,
  });
  await expect(
    initializationPreview(f.db, 'c', 'missing'),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
