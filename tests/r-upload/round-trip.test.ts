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

it('uploads the R historical artifact twice over authenticated HTTP to disposable D1', async () => {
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
  try {
    for (const file of (await readdir('migrations'))
      .filter((name) => name.endsWith('.sql'))
      .sort())
      await db.batch(
        unstable_splitSqlQuery(
          await readFile(join('migrations', file), 'utf8'),
        ).map((sql) => db.prepare(sql)),
      );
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
    await new Promise<void>((resolveListen) =>
      server.listen(0, '127.0.0.1', resolveListen),
    );
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No test address');
    for (let attempt = 0; attempt < 2; attempt++) {
      const output = await promisify(execFile)(
        'Rscript',
        [
          '--vanilla',
          'scripts/import-nflverse.R',
          '--artifact',
          directory,
          '--upload',
        ],
        {
          env: {
            ...process.env,
            FPM_IMPORT_URL: `http://127.0.0.1:${address.port}`,
            FPM_IMPORT_TOKEN: credential,
          },
          timeout: 90000,
        },
      );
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
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await runtime.dispose();
    if (resolve(directory).startsWith(root + sep))
      await rm(directory, { recursive: true, force: true });
  }
});
