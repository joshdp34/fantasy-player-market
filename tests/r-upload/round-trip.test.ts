import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  writeFile,
  rm,
} from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { it, expect } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { app, type AppBindings } from '../../src/worker/app';
import { historicalFixture } from '../helpers/import-fixture';

async function harness() {
  const root = resolve('.wrangler/r-upload-tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'run-'));
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'r-upload',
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
  const db = (await runtime.getD1Database('DB')) as unknown as D1Database;
  const credential = crypto.randomUUID() + crypto.randomUUID();
  const env: AppBindings = {
    DB: db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'true',
    AUTH_BYPASS: 'false',
    IMPORT_TOKEN: credential,
  };
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const part of incoming) chunks.push(Buffer.from(part));
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers))
        if (value)
          headers.set(name, Array.isArray(value) ? value.join(',') : value);
      const response = await app.request(
        `http://localhost${incoming.url}`,
        {
          method: incoming.method,
          headers,
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        },
        env,
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch((error) => {
      outgoing.writeHead(500);
      outgoing.end(String(error));
    });
  });
  const close = async () => {
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await runtime.dispose();
    if (resolve(directory).startsWith(root + sep))
      await rm(directory, { recursive: true, force: true });
  };
  try {
    for (const file of (await readdir('migrations'))
      .filter((name) => name.endsWith('.sql'))
      .sort())
      await db.batch(
        unstable_splitSqlQuery(
          await readFile(join('migrations', file), 'utf8'),
        ).map((sql) => db.prepare(sql)),
      );
    await new Promise<void>((resolveListen) =>
      server.listen(0, '127.0.0.1', resolveListen),
    );
  } catch (error) {
    await close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No test address');
  const rscript = (args: string[]) =>
    promisify(execFile)('Rscript', ['--vanilla', ...args], {
      env: {
        ...process.env,
        FPM_IMPORT_URL: `http://127.0.0.1:${address.port}`,
        FPM_IMPORT_TOKEN: credential,
      },
      timeout: 90000,
    });
  return { directory, db, rscript, close };
}

it('uploads the R historical artifact twice over authenticated HTTP to disposable D1', async () => {
  const { directory, db, rscript, close } = await harness();
  try {
    const fixture = historicalFixture();
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify(fixture.manifest),
    );
    for (let index = 0; index < fixture.chunks.length; index++)
      await writeFile(
        join(directory, `chunk-${String(index).padStart(2, '0')}.json`),
        fixture.chunks[index]!,
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      const output = await rscript([
        'scripts/import-nflverse.R',
        '--artifact',
        directory,
        '--upload',
      ]);
      expect(output.stderr).toContain('Imported 950 rows');
    }
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM data_imports WHERE status='COMPLETE'",
        )
        .first(),
    ).toEqual({ n: 1 });
    expect(
      await db.prepare('SELECT COUNT(*) AS n FROM player_game_stats').first(),
    ).toEqual({ n: 950 });
  } finally {
    await close();
  }
});

it('builds a basketball week in R and uploads it twice', async () => {
  const { directory, db, rscript, close } = await harness();
  try {
    const cache = join(directory, 'cache');
    await rscript([
      '-e',
      `source("tests/r/hoopr-fixture.R"); write_hoopr_fixture(${JSON.stringify(cache.replaceAll('\\', '/'))})`,
    ]);
    const artifact = join(directory, 'artifact');
    const build = await rscript([
      'scripts/import-hoopr.R',
      '--season',
      '2026',
      '--week',
      '1',
      '--cached',
      '--cache-dir',
      cache,
      '--source',
      'release',
      '--out',
      artifact,
      '--upload',
    ]);
    expect(build.stderr).toContain('Prepared week 1: 6 players in 1 chunks');
    const retry = await rscript([
      'scripts/import-hoopr.R',
      '--artifact',
      artifact,
      '--upload',
    ]);
    expect(retry.stderr).toContain('Imported');
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n,MAX(schema_version) AS schema FROM data_imports WHERE status='COMPLETE'",
        )
        .first(),
    ).toEqual({ n: 1, schema: 'fpm-hoopr-v1' });
    expect(
      (
        await db
          .prepare(
            "SELECT id,position,league FROM players WHERE provider='hoopR' ORDER BY id",
          )
          .all()
      ).results,
    ).toEqual(
      [
        ['espn:11', 'G'],
        ['espn:12', 'F'],
        ['espn:13', 'C'],
        ['espn:21', 'G'],
        ['espn:22', 'G'],
        ['espn:31', 'F'],
      ].map(([id, position]) => ({ id, position, league: 'NCAAM' })),
    );
    // Played and did-not-play rows carry statistics; absent and unplayed rows do not.
    expect(
      await db
        .prepare(
          "SELECT stats_json FROM player_game_stats WHERE player_id='espn:11' AND game_id='espn:501'",
        )
        .first(),
    ).toEqual({
      stats_json:
        '{"points":20,"rebounds":8,"assists":4,"steals":2,"blocks":1,"turnovers":3}',
    });
  } finally {
    await close();
  }
});

// Opt-in: FPM_HOOPR_ARTIFACT names a week built by scripts/import-hoopr.R from
// real files. It is uploaded only to this disposable database.
it.skipIf(!process.env.FPM_HOOPR_ARTIFACT)(
  'accepts a real basketball week',
  async () => {
    const { db, rscript, close } = await harness();
    try {
      const artifact = resolve(process.env.FPM_HOOPR_ARTIFACT!);
      const manifest = JSON.parse(
        await readFile(join(artifact, 'manifest.json'), 'utf8'),
      ) as { chunks: { rows: number }[] };
      const output = await rscript([
        'scripts/import-hoopr.R',
        '--artifact',
        artifact,
        '--upload',
      ]);
      expect(output.stderr).toContain('Imported');
      const players = manifest.chunks.reduce((sum, c) => sum + c.rows, 0);
      expect(
        await db
          .prepare("SELECT COUNT(*) AS n FROM players WHERE provider='hoopR'")
          .first(),
      ).toEqual({ n: players });
      expect(
        await db
          .prepare(
            "SELECT COUNT(*) AS n FROM data_imports WHERE status='COMPLETE' AND schema_version='fpm-hoopr-v1'",
          )
          .first(),
      ).toEqual({ n: 1 });
    } finally {
      await close();
    }
  },
  300_000,
);
