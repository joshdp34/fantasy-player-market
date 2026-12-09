import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import {
  readParts,
  readStoredJson,
  splitParts,
  writeParts,
} from '../../src/worker/db/parts';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** A disposable D1 database with migrations applied up to (not including) `before`. */
async function database(before?: string) {
  const root = resolve('.wrangler/stored-parts-tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'run-'));
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'stored-parts-test',
      modules: true,
      script: 'export default { fetch() { return new Response("test"); } }',
      compatibilityDate: '2026-11-24',
      d1Databases: { DB: crypto.randomUUID() },
    }),
    resourcePersistencePath: directory,
    isolatedResourcePersistencePath: join(directory, 'isolated'),
    resourceTmpPath: join(directory, 'tmp'),
    enableDevRegistry: false,
    telemetry: { enabled: false },
  });
  close = async () => {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  };
  const db = (await runtime.getD1Database('DB')) as unknown as D1Database;
  const files = (await readdir('migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const apply = async (file: string) =>
    db.batch(
      unstable_splitSqlQuery(
        await readFile(join('migrations', file), 'utf8'),
      ).map((sql) => db.prepare(sql)),
    );
  for (const file of files.filter((file) => !before || file < before))
    await apply(file);
  return { db, apply };
}

it('splits values without separating a surrogate pair', () => {
  expect(splitParts('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
  expect(splitParts('ab😀cd', 3)).toEqual(['ab', '😀c', 'd']);
  expect(splitParts('', 3)).toEqual([]);
  expect(splitParts('x'.repeat(900_001))).toHaveLength(3);
});

it('stores immutable parts and rejects an incomplete value', async () => {
  const { db } = await database();
  const value = JSON.stringify({ text: 'é'.repeat(900_000) });
  const stored = {
    ref: await writeParts(db, 'SETTLEMENT_RESULT', 'run-1', value),
  };
  expect(stored.ref).toEqual({ parts: 3 });
  // A retry that rewrites the same owner's parts changes nothing.
  await writeParts(db, 'SETTLEMENT_RESULT', 'run-1', value);
  expect(await readParts(db, 'SETTLEMENT_RESULT', 'run-1', stored.ref)).toBe(
    value,
  );
  // A reference can name parts kept under another owner ID.
  expect(
    await readParts(db, 'SETTLEMENT_RESULT', 'unrelated', {
      ...stored.ref,
      owner: 'run-1',
    }),
  ).toBe(value);
  // Values above one batch's byte limit are written in several batches.
  const large = 'x'.repeat(4_400_001);
  const ref = await writeParts(db, 'SETTLEMENT_RESULT', 'run-2', large);
  expect(ref).toEqual({ parts: 12 });
  expect(await readParts(db, 'SETTLEMENT_RESULT', 'run-2', ref)).toBe(large);
  expect(
    await readStoredJson(
      db,
      'SETTLEMENT_RESULT',
      'run-1',
      JSON.stringify({ stored: stored.ref }),
    ),
  ).toEqual(JSON.parse(value));
  await expect(
    readParts(db, 'SETTLEMENT_RESULT', 'run-1', { parts: 4 }),
  ).rejects.toMatchObject({ code: 'STORED_VALUE_INCOMPLETE' });
  await expect(
    db.prepare("UPDATE stored_parts SET body='x'").run(),
  ).rejects.toThrow('immutable');
  await expect(db.prepare('DELETE FROM stored_parts').run()).rejects.toThrow(
    'immutable',
  );
}, 60000);

it('converts existing large rows when migration 0017 runs', async () => {
  const { db, apply } = await database('0017');
  const run = (sql: string, ...args: (string | number)[]) =>
    db
      .prepare(sql)
      .bind(...args)
      .run();
  await run(
    "INSERT INTO competitions(id,name,season,starts_at,ends_at) VALUES('c','Old',2026,1,2)",
  );
  await run(
    "INSERT INTO competition_settings(competition_id,version) VALUES('c',1)",
  );
  const body = JSON.stringify({
    snapshot: {
      snapshotId: 'snap',
      eligiblePool: [{ playerId: 'p1', position: 'QB' }],
      prices: [{ playerId: 'p1', finalPriceCents: 700, extra: 'y' }],
      positionalMedians: [
        { position: 'QB', performanceRating: 12.5, cohort: ['p1'] },
      ],
    },
    history: [{ playerId: 'p1', note: 'h'.repeat(900_000) }],
    noHistory: [],
    sourceIds: ['i1'],
  });
  await run(
    "INSERT INTO market_initializations(competition_id,settings_version,first_week,body_json) VALUES('c',1,12,?)",
    body,
  );
  const result = JSON.stringify({
    snapshot: { prices: [{ playerId: 'p1' }, { playerId: 'p2' }] },
    request: { week: 12, noHistory: [] },
    cutoff: 5,
    expires: 6,
    padding: 'r'.repeat(500_000),
  });
  await run(
    "INSERT INTO initialization_previews(id,competition_id,state_json,result_json) VALUES('v','c','{}',?)",
    result,
  );
  await apply('0017_stored_parts.sql');
  const index = (await db
    .prepare(
      "SELECT body_json FROM market_initializations WHERE competition_id='c'",
    )
    .first<{ body_json: string }>())!.body_json;
  expect(JSON.parse(index)).toEqual({
    snapshot: {
      snapshotId: 'snap',
      eligiblePool: [{ playerId: 'p1', position: 'QB' }],
      prices: [{ playerId: 'p1' }],
      positionalMedians: [{ position: 'QB', performanceRating: 12.5 }],
    },
    stored: { parts: 3 },
  });
  expect(await readStoredJson(db, 'INITIALIZATION', 'c', index)).toEqual(
    JSON.parse(body),
  );
  const summary = (await db
    .prepare("SELECT result_json FROM initialization_previews WHERE id='v'")
    .first<{ result_json: string }>())!.result_json;
  expect(JSON.parse(summary)).toEqual({
    request: { week: 12 },
    cutoff: 5,
    expires: 6,
    playerCount: 2,
    stored: { parts: 2 },
  });
  expect(
    await readStoredJson(db, 'INITIALIZATION_PREVIEW', 'v', summary),
  ).toEqual(JSON.parse(result));
  await expect(
    run(
      "UPDATE market_initializations SET first_week=2 WHERE competition_id='c'",
    ),
  ).rejects.toThrow('immutable');
  await expect(
    run("UPDATE initialization_previews SET state_json='{}' WHERE id='v'"),
  ).rejects.toThrow('immutable');
}, 60000);
