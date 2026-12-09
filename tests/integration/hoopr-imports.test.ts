import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { app, type AppBindings } from '../../src/worker/app';
import {
  readHooprImportHistory,
  readImportHistory,
} from '../../src/worker/imports/service';
import {
  latestSchedule,
  storeSchedule,
} from '../../src/worker/settlement/schedule';
import type { HooprRecord } from '../../src/shared/hoopr-contract';
import {
  GAMES,
  WEEK_ONE,
  hooprFixture,
  hooprRecords,
} from '../helpers/hoopr-fixture';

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

async function upload(
  fixture: Awaited<ReturnType<typeof hooprFixture>>,
  credential = token,
) {
  const created = await request(
    '',
    'POST',
    JSON.stringify(fixture.manifest),
    credential,
  );
  expect(created.status).toBe(200);
  const { id } = (await created.json()) as { id: string };
  for (let index = 0; index < fixture.chunks.length; index++) {
    const response = await request(
      `/${id}/chunks/${index}`,
      'PUT',
      fixture.chunks[index],
      credential,
    );
    expect(response.status).toBe(200);
  }
  return id;
}
const rows = async (sql: string) =>
  (await db.prepare(sql).all<Record<string, unknown>>()).results;

describe('basketball import protocol', () => {
  it('accepts a basketball week through the import routes', async () => {
    const id = await upload(await hooprFixture());
    const preview = await (await request(`/${id}/preview`)).json();
    expect(preview).toMatchObject({
      rowCount: 4,
      issues: [],
      readyForAllImportedPlayers: true,
    });
    expect((await request(`/${id}/complete`, 'POST')).status).toBe(200);
    // A retry of the same content is the same complete import.
    expect(
      await (await request(`/${id}/complete`, 'POST')).json(),
    ).toMatchObject({ status: 'COMPLETE' });
    expect(
      await rows(`SELECT provider,schema_version FROM data_imports`),
    ).toEqual([{ provider: 'hoopR', schema_version: 'fpm-hoopr-v1' }]);
    expect(
      await rows(
        `SELECT id,provider,league,sport,position,team FROM players ORDER BY id`,
      ),
    ).toEqual([
      {
        id: 'espn:100',
        provider: 'hoopR',
        league: 'NCAAM',
        sport: 'basketball',
        position: 'G',
        team: '1',
      },
      {
        id: 'espn:200',
        provider: 'hoopR',
        league: 'NCAAM',
        sport: 'basketball',
        position: 'F',
        team: '2',
      },
      {
        id: 'espn:300',
        provider: 'hoopR',
        league: 'NCAAM',
        sport: 'basketball',
        position: 'C',
        team: '3',
      },
      {
        id: 'espn:400',
        provider: 'hoopR',
        league: 'NCAAM',
        sport: 'basketball',
        position: 'G',
        team: '4',
      },
    ]);
    expect(
      await rows(`SELECT id,league,season_type,week FROM games ORDER BY id`),
    ).toEqual([
      { id: 'espn:401', league: 'NCAAM', season_type: 'REG', week: 6 },
      { id: 'espn:402', league: 'NCAAM', season_type: 'REG', week: 6 },
      { id: 'espn:403', league: 'NCAAM', season_type: 'POST', week: 6 },
    ]);
    // Absent players have no box score row to store.
    const stats = await rows(
      `SELECT player_id,game_id,participation_status AS p,stats_json,passing_yards FROM player_game_stats ORDER BY player_id,game_id`,
    );
    expect(stats.map((s) => [s.player_id, s.game_id, s.p])).toEqual([
      ['espn:100', 'espn:401', 'PLAYED'],
      ['espn:100', 'espn:402', 'DID_NOT_PLAY'],
      ['espn:200', 'espn:403', 'PLAYED'],
      ['espn:300', 'espn:402', 'PLAYED'],
      ['espn:300', 'espn:403', 'DID_NOT_PLAY'],
    ]);
    expect(JSON.parse(String(stats[0]!.stats_json))).toMatchObject({
      points: 20,
      rebounds: 8,
    });
    expect(stats[0]!.passing_yards).toBeNull();
    expect(stats[4]!.stats_json).toBeNull();

    const read = await readHooprImportHistory(db, id, [
      '100',
      '200',
      '300',
      '400',
    ]);
    expect(
      read.history.map((h) => [h.playerId, h.gameId, h.participation]),
    ).toEqual([
      ['espn:100', 'espn:401', 'PLAYED'],
      ['espn:100', 'espn:402', 'DID_NOT_PLAY'],
      ['espn:300', 'espn:402', 'PLAYED'],
    ]);
    expect(read.idle).toEqual(['espn:400']);
    // D33 item 8: a player absent from the whole week has no observation.
    const absent = await readHooprImportHistory(db, id, ['100', '999']);
    expect(absent.history.map((h) => h.playerId)).toEqual([
      'espn:100',
      'espn:100',
    ]);
    expect(absent.idle).toEqual([]);
    await expect(readImportHistory(db, id, ['100'])).rejects.toThrow(
      /not an NFL import/,
    );
  });

  it('rejects incomplete weeks and keeps unresolved players out of settlement', async () => {
    const missing = hooprRecords();
    missing[0]!.games.pop();
    const bad = await upload(await hooprFixture(missing));
    const preview = await request(`/${bad}/preview`);
    expect(preview.status).toBe(422);
    expect(await preview.json()).toMatchObject({
      error: { message: expect.stringMatching(/team games/) },
    });

    const unresolved = hooprRecords();
    unresolved[2]!.games[0] = {
      ...unresolved[2]!.games[0]!,
      participation: 'UNKNOWN',
      stats: null,
      minutes: null,
      evidence: { kind: 'UNRESOLVED', detail: 'Box score missing' },
    } as HooprRecord['games'][number];
    const id = await upload(await hooprFixture(unresolved));
    expect(await (await request(`/${id}/preview`)).json()).toMatchObject({
      issues: [
        {
          playerId: '300',
          gameId: '402',
          message: 'Participation needs game-specific evidence',
        },
      ],
    });
    expect((await request(`/${id}/complete`, 'POST')).status).toBe(200);
    await expect(readHooprImportHistory(db, id, ['300'])).rejects.toThrow(
      /300 402/,
    );
    expect(
      (await readHooprImportHistory(db, id, ['100'])).history,
    ).toHaveLength(2);
  });

  it('accepts 200 records in a chunk and rejects a manifest without hoopR', async () => {
    const records: HooprRecord[] = Array.from({ length: 200 }, (_, index) => ({
      player: {
        id: String(1000 + index),
        name: `Player ${index}`,
        position: 'G',
        team: '1',
      },
      games: [
        {
          game: GAMES.monday,
          participation: 'PLAYED',
          minutes: 10,
          didNotPlay: false,
          stats: {
            points: 2,
            rebounds: 1,
            assists: 0,
            steals: 0,
            blocks: 0,
            turnovers: 0,
          },
          evidence: { kind: 'BOX_SCORE', detail: 'ESPN box score' },
        },
      ],
    }));
    const fixture = await hooprFixture(records, { perChunk: 200 });
    expect(fixture.manifest.chunks[0]!.bytes).toBeGreaterThan(96 * 1024);
    const id = await upload(fixture);
    expect((await request(`/${id}/complete`, 'POST')).status).toBe(200);
    expect(await rows('SELECT COUNT(*) AS n FROM import_records')).toEqual([
      { n: 200 },
    ]);
    const response = await request(
      '',
      'POST',
      JSON.stringify({ ...fixture.manifest, packages: { R: '4.6.1' } }),
    );
    expect(response.status).toBe(422);
  });

  it('keeps NFL and NCAAM schedules for the same season apart', async () => {
    const base = {
      season: 2027,
      retrievedAt: '2026-12-01T12:00:00Z',
      source: 'https://example.test/schedule',
      complete: true,
    };
    await storeSchedule(db, {
      ...base,
      league: 'NCAAM',
      weekOneStartsOn: WEEK_ONE,
      games: [
        {
          id: '401',
          week: 6,
          kind: 'REGULAR',
          homeTeam: '1',
          awayTeam: '2',
          kickoffAt: GAMES.monday.kickoffAt,
          status: 'SCHEDULED',
        },
        {
          id: '402',
          week: 6,
          kind: 'REGULAR',
          homeTeam: '1',
          awayTeam: '3',
          kickoffAt: GAMES.saturday.kickoffAt,
          status: 'SCHEDULED',
        },
      ],
    });
    await storeSchedule(db, {
      ...base,
      retrievedAt: '2026-11-30T12:00:00Z',
      games: [
        {
          id: '2027_01_AAA_BBB',
          week: 1,
          homeTeam: 'AAA',
          awayTeam: 'BBB',
          kickoffAt: '2027-09-10T00:20:00Z',
          status: 'SCHEDULED',
        },
      ],
    });
    expect(
      (await latestSchedule(db, 2027)).data.games.map((g) => g.id),
    ).toEqual(['2027_01_AAA_BBB']);
    expect((await latestSchedule(db, 2027, 'NCAAM')).data.games).toHaveLength(
      2,
    );
    expect(
      await rows('SELECT league FROM schedule_snapshots ORDER BY league'),
    ).toEqual([{ league: 'NCAAM' }, { league: 'NFL' }]);
    const due = await request('/schedule/due?season=2027&league=NCAAM');
    expect(await due.json()).toHaveProperty('due');
    expect((await request('/schedule/due?season=2027&league=NHL')).status).toBe(
      400,
    );
  });
});
