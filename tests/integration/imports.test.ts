import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { app, type AppBindings } from '../../src/worker/app';
import {
  completeImport,
  previewImport,
  readImportHistory,
  registerImport,
  stageChunk,
  sha256,
} from '../../src/worker/imports/service';
import { calculateWeeklyPrice } from '../../src/shared/engine/pricing';
import { scoreStats } from '../../src/shared/engine/scoring';
import { importChunkSchema } from '../../src/shared/import-contract';
import { historicalFixture, smallFixture } from '../helpers/import-fixture';

let runtime: Miniflare | undefined;
let db: D1Database;
let directory: string;
const root = resolve('.wrangler/import-tests');
const token = 'test-import-credential-000000000000000000000000';
const manual = 'test-manual-credential-000000000000000000000000';
beforeEach(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, 'run-'));
  runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'import-test',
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
  db = (await runtime.getD1Database('DB')) as unknown as D1Database;
  for (const file of (await readdir('migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    await db.batch(
      unstable_splitSqlQuery(
        await readFile(join('migrations', file), 'utf8'),
      ).map((sql) => db.prepare(sql)),
    );
  }
});
afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
  if (directory && resolve(directory).startsWith(root + sep))
    await rm(directory, { recursive: true, force: true });
});
const env = (): AppBindings => ({
  DB: db,
  ASSETS: {} as Fetcher,
  ENVIRONMENT: 'local',
  DEMO_DATA: 'true',
  AUTH_BYPASS: 'false',
  IMPORT_TOKEN: token,
  MANUAL_IMPORT_TOKEN: manual,
  MANUAL_IMPORT_ACTOR: 'test-admin',
});
const request = (
  path: string,
  method = 'GET',
  body?: string,
  credential = token,
  headers: Record<string, string> = {},
) =>
  app.request(
    `/api/imports${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    },
    env(),
  );
async function stage(
  fixture:
    | Awaited<ReturnType<typeof smallFixture>>
    | ReturnType<typeof historicalFixture>,
) {
  const result = await registerImport(db, fixture.manifest);
  for (let index = 0; index < fixture.chunks.length; index++)
    await stageChunk(db, result.id, index, fixture.chunks[index]!);
  return result.id;
}
async function count(table: string) {
  return (await db
    .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
    .first<{ n: number }>())!.n;
}

describe('NFL import protocol', () => {
  it('updates current metadata from newer imports without rewriting historical game evidence', async () => {
    const unfinished = await smallFixture((row) => {
      row.game!.status = 'UNKNOWN';
      row.game!.finalObservedAt = null;
    });
    const oldId = await stage(unfinished);
    await completeImport(db, oldId, 'test');
    const finished = await smallFixture((row) => {
      row.player.name = 'Revised player name';
    });
    finished.manifest.retrievedAt = new Date(
      Date.parse(finished.manifest.retrievedAt) + 1000,
    ).toISOString();
    const newId = await stage(finished);
    await completeImport(db, newId, 'test');
    expect(
      await db
        .prepare('SELECT status FROM games WHERE id=?')
        .bind(finished.record.game!.id)
        .first(),
    ).toEqual({ status: 'FINAL' });
    await expect(
      readImportHistory(db, oldId, [finished.record.player.id]),
    ).rejects.toThrow(/not confirmed final/);
    const stale = await smallFixture((row) => {
      row.player.name = 'Stale player name';
    });
    const staleId = await stage(stale);
    await completeImport(db, staleId, 'test');
    expect(
      await db
        .prepare('SELECT display_name FROM players WHERE external_player_id=?')
        .bind(stale.record.player.id)
        .first(),
    ).toEqual({ display_name: 'Revised player name' });
  });
  it('imports a real full historical week twice without duplicate observations', async () => {
    const fixture = historicalFixture();
    const id = await stage(fixture);
    const preview = await previewImport(db, id);
    expect(preview.rowCount).toBe(950);
    expect(preview.issues.length).toBeGreaterThan(0);
    await expect(readImportHistory(db, id, ['00-0023459'])).rejects.toThrow(
      'not complete',
    );
    expect(await count('player_game_stats')).toBe(0);
    await completeImport(db, id, 'test-runner');
    expect(await count('games')).toBe(16);
    expect(await count('import_records')).toBe(950);
    const observations = await count('player_game_stats');
    expect(await stage(fixture)).toBe(id);
    await completeImport(db, id, 'test-runner');
    expect(await count('data_imports')).toBe(1);
    expect(await count('player_game_stats')).toBe(observations);
    const history = await readImportHistory(db, id, ['00-0023459']);
    expect(history.history[0]!.stats!.passing_yards).toBe(244);
    expect(history.history[0]!.participation).toBe('PLAYED');
    expect(history.history[0]!.revisionId).toBe(`${id}:00-0023459`);
    const status = await app.request('/api/data-status', {}, env());
    expect(await status.json()).toMatchObject({
      latest: {
        season: 2025,
        week: 1,
        retrievedAt: new Date(fixture.manifest.retrievedAt).toISOString(),
      },
    });
    // Each league reports its own imports.
    expect(
      await (
        await app.request('/api/data-status?league=NCAAM', {}, env())
      ).json(),
    ).toEqual({ latest: null });
    expect(
      (await app.request('/api/data-status?league=MLB', {}, env())).status,
    ).toBe(400);
  }, 60000);

  it('rejects interrupted uploads and malformed or altered chunks', async () => {
    const fixture = await smallFixture();
    const { id } = await registerImport(db, fixture.manifest);
    await expect(completeImport(db, id, 'test')).rejects.toThrow(/incomplete/);
    await expect(
      stageChunk(db, id, 0, fixture.chunks[0] + ' '),
    ).rejects.toThrow(/checksum/);
    expect(await count('players')).toBe(0);
    expect(await count('player_game_stats')).toBe(0);
    const altered = JSON.stringify({
      records: [
        {
          ...fixture.record,
          stats: { ...fixture.record.stats, receptions: -1 },
        },
      ],
    });
    const malformed = {
      ...fixture.manifest,
      chunks: [
        {
          sha256: await sha256(altered),
          bytes: new TextEncoder().encode(altered).byteLength,
          rows: 1,
        },
      ],
    };
    const bad = await registerImport(db, malformed);
    await expect(stageChunk(db, bad.id, 0, altered)).rejects.toThrow();
  });

  it('enforces bearer credentials, manual scope and exact-preview approval', async () => {
    const fixture = await smallFixture((record) => {
      record.evidence = {
        kind: 'MANUAL',
        reference: 'https://example.test/game-evidence',
        detail: 'Reviewed stats',
        reason: 'Source correction',
      };
    }, true);
    expect(
      (await request('', 'POST', JSON.stringify(fixture.manifest), 'wrong'))
        .status,
    ).toBe(401);
    expect(
      (await request('', 'POST', JSON.stringify(fixture.manifest))).status,
    ).toBe(403);
    const registered = await request(
      '',
      'POST',
      JSON.stringify(fixture.manifest),
      manual,
    );
    expect(registered.status).toBe(200);
    const { id } = (await registered.json()) as { id: string };
    expect(
      (await request(`/${id}/chunks/0`, 'PUT', fixture.chunks[0])).status,
    ).toBe(403);
    expect(
      (await request(`/${id}/chunks/0`, 'PUT', fixture.chunks[0], manual))
        .status,
    ).toBe(200);
    expect(
      (await request(`/${id}/preview`, 'GET', undefined, manual)).status,
    ).toBe(200);
    expect(
      (await request(`/${id}/complete`, 'POST', undefined, manual)).status,
    ).toBe(409);
    expect(
      (
        await request(`/${id}/complete`, 'POST', undefined, manual, {
          'X-Approved-Import': id,
        })
      ).status,
    ).toBe(200);
    expect(
      await db
        .prepare(
          'SELECT credential_actor FROM import_receipts WHERE import_id=?',
        )
        .bind(id)
        .first(),
    ).toEqual({ credential_actor: 'test-admin' });
  });

  it('keeps ambiguous participation and missing required players out of settlement', async () => {
    const fixture = await smallFixture((record) => {
      record.participation = 'UNKNOWN';
      record.evidence.kind = 'UNRESOLVED';
      record.stats = null;
    });
    const id = await stage(fixture);
    await completeImport(db, id, 'test');
    await expect(readImportHistory(db, id, ['00-0023459'])).rejects.toThrow(
      /Participation/,
    );
    await expect(readImportHistory(db, id, ['00-9999999'])).rejects.toThrow(
      /No imported record/,
    );
  });

  it('preserves original revision pricing after a later statistical correction', async () => {
    const original = await smallFixture();
    const originalId = await stage(original);
    await completeImport(db, originalId, 'test');
    const before = await readImportHistory(db, originalId, [
      original.record.player.id,
    ]);
    const originalPoints = scoreStats(before.history[0]!.stats!).fantasyPoints;
    const price = calculateWeeklyPrice({
      previousPriceCents: 6000,
      fantasyPointsNewestFirst: [originalPoints],
      sharesBought: 0,
      sharesSold: 0,
      startingSharesOutstanding: 0,
    });
    const corrected = await smallFixture((row) => {
      row.stats!.passing_yards += 25;
    });
    const correctionId = await stage(corrected);
    await completeImport(db, correctionId, 'test');
    expect(correctionId).not.toBe(originalId);
    expect(await count('player_game_stats')).toBe(2);
    const replay = await readImportHistory(db, originalId, [
      original.record.player.id,
    ]);
    expect(replay).toEqual(before);
    expect(
      calculateWeeklyPrice({
        previousPriceCents: 6000,
        fantasyPointsNewestFirst: [
          scoreStats(replay.history[0]!.stats!).fantasyPoints,
        ],
        sharesBought: 0,
        sharesSold: 0,
        startingSharesOutstanding: 0,
      }),
    ).toEqual(price);
    await expect(
      db
        .prepare('UPDATE import_records SET body_json=? WHERE import_id=?')
        .bind('{}', originalId)
        .run(),
    ).rejects.toThrow(/immutable/);
  });

  it('completes simultaneous retries once and rolls back failed batches', async () => {
    const fixture = await smallFixture();
    const id = await stage(fixture);
    await Promise.all([
      completeImport(db, id, 'test'),
      completeImport(db, id, 'test'),
    ]);
    expect(await count('player_game_stats')).toBe(1);
    expect(await count('import_receipts')).toBe(1);
    const broken = await smallFixture((row) => {
      row.player.id = '00-9999999';
    });
    const brokenId = await stage(broken);
    await db
      .prepare(
        `CREATE TRIGGER reject_test_stats BEFORE INSERT ON player_game_stats WHEN NEW.import_id='${brokenId}' BEGIN SELECT RAISE(ABORT,'test rollback'); END`,
      )
      .run();
    await expect(completeImport(db, brokenId, 'test')).rejects.toThrow(
      /test rollback/,
    );
    expect(await count('players')).toBe(1);
    expect(await count('import_records')).toBe(1);
    expect(
      await db
        .prepare('SELECT status FROM data_imports WHERE id=?')
        .bind(brokenId)
        .first(),
    ).toEqual({ status: 'STAGING' });
  });

  it('blocks duplicate players and missing expected games before any observation writes', async () => {
    const fixture = await smallFixture();
    const record = importChunkSchema.parse(JSON.parse(fixture.chunks[0]!))
      .records[0]!;
    const body = JSON.stringify({ records: [record, record] });
    const duplicate = {
      manifest: {
        ...fixture.manifest,
        chunks: [
          {
            sha256: await sha256(body),
            bytes: new TextEncoder().encode(body).byteLength,
            rows: 2,
          },
        ],
      },
      chunks: [body],
    };
    const id = await stage(duplicate);
    await expect(completeImport(db, id, 'test')).rejects.toThrow(
      /Duplicate player/,
    );
    const missing = {
      ...fixture,
      manifest: {
        ...fixture.manifest,
        expectedGameIds: [
          ...fixture.manifest.expectedGameIds,
          '2025_01_FAKE_GAME',
        ],
      },
    };
    const missingId = await stage(missing);
    await expect(completeImport(db, missingId, 'test')).rejects.toThrow(
      /coverage/,
    );
    expect(await count('player_game_stats')).toBe(0);
  });
});
