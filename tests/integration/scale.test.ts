// Phase 1 of docs/BASKETBALL_PLAN.md: measures initialization and settlement
// on a large synthetic market in a disposable database. Opt-in because it runs
// for minutes: FPM_SCALE_PLAYERS=1900 npx vitest run --config
// vitest.integration.config.ts tests/integration/scale.test.ts
import { writeFile } from 'node:fs/promises';
import { afterAll, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { historicalFixture } from '../helpers/import-fixture';
import {
  registerImport,
  stageChunk,
  completeImport,
  sha256,
} from '../../src/worker/imports/service';
import {
  importChunkSchema,
  importManifestSchema,
  type ImportRecord,
} from '../../src/shared/import-contract';
import {
  prepareInitialization,
  publishInitialization,
} from '../../src/worker/settlement/initialize';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';
import {
  storeSchedule,
  type Schedule,
} from '../../src/worker/settlement/schedule';
import { readMarketState } from '../../src/worker/settlement/inputs';
import { createMembership } from '../../src/worker/db/members';

const players = Number(process.env.FPM_SCALE_PLAYERS ?? 0);
const members = Number(process.env.FPM_SCALE_MEMBERS ?? 300);
const DAY = 86400000;
const TEAMS = Array.from(
  { length: 32 },
  (_, i) => `T${String(i).padStart(2, '0')}`,
);

interface Usage {
  batches: number;
  maxBatchStatements: number;
  maxSqlBytes: number;
  maxBoundBytes: number;
  totalBoundBytes: number;
}
const bytes = (value: unknown) =>
  typeof value === 'string' ? Buffer.byteLength(value) : 8;
function instrument(db: D1Database) {
  let usage: Usage;
  const reset = () =>
    (usage = {
      batches: 0,
      maxBatchStatements: 0,
      maxSqlBytes: 0,
      maxBoundBytes: 0,
      totalBoundBytes: 0,
    });
  reset();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        if (key === 'bind')
          return (...args: unknown[]) => {
            for (const arg of args) {
              usage.maxBoundBytes = Math.max(usage.maxBoundBytes, bytes(arg));
              usage.totalBoundBytes += bytes(arg);
            }
            return target.bind(...args);
          };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) => {
          usage.maxSqlBytes = Math.max(usage.maxSqlBytes, bytes(sql));
          return wrap(target.prepare(sql));
        };
      if (key === 'batch')
        return (statements: D1PreparedStatement[]) => {
          usage.batches++;
          usage.maxBatchStatements = Math.max(
            usage.maxBatchStatements,
            statements.length,
          );
          return target.batch(statements);
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return { db: proxy, reset, usage: () => ({ ...usage }) };
}

const results: Record<string, unknown>[] = [];
async function measure<T>(
  name: string,
  meter: ReturnType<typeof instrument>,
  action: () => Promise<T>,
) {
  meter.reset();
  const cpu = process.cpuUsage(),
    started = performance.now();
  const value = await action();
  const used = process.cpuUsage(cpu);
  results.push({
    step: name,
    wallMs: Math.round(performance.now() - started),
    cpuMs: Math.round((used.user + used.system) / 1000),
    ...meter.usage(),
  });
  return value;
}

function games(season: number, week: number, kickoff: number, final: boolean) {
  return Array.from({ length: 16 }, (_, g) => ({
    id: `${season}_${String(week).padStart(2, '0')}_${TEAMS[2 * g]}_${TEAMS[2 * g + 1]}`,
    season,
    week,
    seasonType: 'REG' as const,
    homeTeam: TEAMS[2 * g + 1]!,
    awayTeam: TEAMS[2 * g]!,
    kickoffAt: new Date(kickoff).toISOString(),
    status: final ? ('FINAL' as const) : ('SCHEDULED' as const),
    finalObservedAt: final
      ? new Date(kickoff + 4 * 3600000).toISOString()
      : null,
    evidence: 'Synthetic final game for the scale measurement',
  }));
}

async function importSyntheticWeek(
  db: D1Database,
  template: ImportRecord,
  season: number,
  week: number,
  kickoff: number,
) {
  const weekGames = games(season, week, kickoff, true);
  const records: ImportRecord[] = Array.from({ length: players }, (_, i) => {
    const team = TEAMS[i % 32]!;
    const game = weekGames.find(
      (g) => g.homeTeam === team || g.awayTeam === team,
    )!;
    const seed = (i * 7919 + week * 104729 + season) % 997;
    return {
      ...template,
      player: {
        id: externalId(i),
        name: `Player ${i}`,
        position: position(i),
        team,
      },
      game,
      participation: 'PLAYED',
      stats: {
        passing_yards: seed % 300,
        passing_touchdowns: seed % 4,
        interceptions: seed % 2,
        rushing_yards: (seed * 3) % 120,
        rushing_touchdowns: seed % 2,
        receptions: seed % 9,
        receiving_yards: (seed * 5) % 140,
        receiving_touchdowns: (seed >> 2) % 2,
        fumbles_lost: 0,
        two_point_conversions: 0,
      },
    };
  });
  const chunks: string[] = [];
  for (let i = 0; i < records.length; i += 40)
    chunks.push(JSON.stringify({ records: records.slice(i, i + 40) }));
  const source = historicalFixture().manifest;
  const manifest = importManifestSchema.parse({
    ...source,
    season,
    week,
    retrievedAt: new Date(kickoff + 5 * 3600000).toISOString(),
    expectedGameIds: weekGames.map((g) => g.id),
    chunks: await Promise.all(
      chunks.map(async (body) => ({
        sha256: await sha256(body),
        bytes: Buffer.byteLength(body),
        rows: (JSON.parse(body) as { records: unknown[] }).records.length,
      })),
    ),
  });
  const registered = await registerImport(db, manifest);
  for (const [index, body] of chunks.entries())
    await stageChunk(db, registered.id, index, body);
  await completeImport(db, registered.id, 'scale');
  return {
    id: registered.id,
    chunkBytes: chunks.reduce((n, c) => n + Buffer.byteLength(c), 0),
  };
}
const externalId = (i: number) => `00-${String(1000000 + i)}`;
const position = (i: number) =>
  (['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'TE'] as const)[i % 8]!;

const summary: Record<string, unknown> = {};
afterAll(async () => {
  if (!results.length) return;
  console.table(results);
  // Vitest hides output from passing tests, so FPM_SCALE_OUT keeps a copy.
  if (process.env.FPM_SCALE_OUT)
    await writeFile(
      process.env.FPM_SCALE_OUT,
      JSON.stringify({ ...summary, steps: results }, null, 1),
    );
});

it.runIf(players > 0)(
  `initializes and settles ${players} players`,
  async () => {
    const f = await tradingDatabase({ playerIds: [] });
    const meter = instrument(f.db);
    const db = meter.db;
    try {
      const template = importChunkSchema
        .parse(JSON.parse(historicalFixture().chunks[0]!))
        .records.find((row) => row.player.id === '00-0023459')!;
      await f.run("UPDATE users SET role='admin' WHERE id='alice'");
      await f.run(
        "INSERT INTO competitions(id,name,season,starts_at,ends_at) VALUES('c','Scale',2026,1,?)",
        Date.now() + 365 * DAY,
      );
      await f.run(
        "INSERT INTO competition_settings(competition_id,version,formula_version) VALUES('c',1,'fpm-v2')",
      );
      await f.run(
        "UPDATE competitions SET active_settings_version=1 WHERE id='c'",
      );
      // Prepare each batch just before sending it: thousands of pending
      // statements at once overwhelm the local Miniflare proxy.
      for (let start = 0; start < players; start += 50) {
        const inserts: D1PreparedStatement[] = [];
        for (let i = start; i < Math.min(players, start + 50); i++) {
          const id = `nflverse:${externalId(i)}`;
          inserts.push(
            f.db
              .prepare(
                "INSERT INTO players(id,external_player_id,display_name,position,team,status) VALUES(?,?,?,?,?,'ACTIVE')",
              )
              .bind(
                id,
                externalId(i),
                `Player ${i}`,
                position(i),
                TEAMS[i % 32]!,
              ),
            f.db
              .prepare(
                'INSERT INTO competition_players(competition_id,player_id) VALUES(?,?)',
              )
              .bind('c', id),
          );
        }
        await f.db.batch(inserts);
      }

      const history: string[] = [];
      let importBytes = 0;
      await measure('18 history imports', meter, async () => {
        for (let week = 1; week <= 18; week++) {
          const result = await importSyntheticWeek(
            db,
            template,
            2025,
            week,
            Date.now() - (400 - week * 7) * DAY,
          );
          history.push(result.id);
          importBytes = result.chunkBytes;
        }
      });
      const schedule = (week1: number, final: boolean): Schedule => ({
        season: 2026,
        retrievedAt: new Date().toISOString(),
        source: 'https://example.test/schedule',
        complete: true,
        games: Array.from({ length: 18 }, (_, w) =>
          games(
            2026,
            w + 1,
            w === 0 ? week1 : Date.now() + (w * 7 + 2) * DAY,
            w === 0 && final,
          ).map((g) => ({
            id: g.id,
            week: g.week,
            homeTeam: g.homeTeam,
            awayTeam: g.awayTeam,
            kickoffAt: g.kickoffAt,
            status: g.status,
          })),
        ).flat(),
      });
      await storeSchedule(db, schedule(Date.now() + 2 * DAY, false));
      const preview = await measure('prepare initialization', meter, () =>
        prepareInitialization(db, 'c', {
          week: 1,
          historyImportIds: history,
          noHistory: [],
        }),
      );
      await measure('publish initialization', meter, () =>
        publishInitialization(db, 'c', preview.id, 'alice', 'Scale test'),
      );
      for (let m = 0; m < members; m++) {
        await f.run(
          "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject) VALUES(?,?,?,?,'test',?)",
          `u${m}`,
          `u${m}@example.test`,
          `User ${m}`,
          `user_${m}`,
          `u${m}`,
        );
        await createMembership(f.db, { competitionId: 'c', userId: `u${m}` });
      }
      const cutoff = Date.now() - 8 * DAY;
      await measure('current-week import', meter, () =>
        importSyntheticWeek(db, template, 2026, 1, cutoff),
      );
      const period = `first:${preview.id}`;
      await f.run(
        "UPDATE market_periods SET opens_at=?,closes_at=?,status='LOCKED' WHERE id=?",
        cutoff - 7 * DAY,
        cutoff,
        period,
      );
      await storeSchedule(db, schedule(cutoff, true));
      const state = await readMarketState(f.db, 'c', period);
      const parsed = JSON.parse(state.serialized) as Record<string, unknown>;
      const parts = Object.fromEntries(
        Object.entries(parsed).map(([key, value]) => [
          key,
          bytes(JSON.stringify(value)),
        ]),
      );
      const slowest = { wallMs: 0, cpuMs: 0 };
      let calls = 0,
        run = { id: '', status: 'PREPARING' } as { id: string; status: string };
      await measure('prepare settlement (all calls)', meter, async () => {
        while (run.status !== 'READY' && calls < 1000) {
          const cpu = process.cpuUsage(),
            started = performance.now();
          run = await prepareSettlement(db, 'c', period);
          const used = process.cpuUsage(cpu);
          slowest.wallMs = Math.max(
            slowest.wallMs,
            performance.now() - started,
          );
          slowest.cpuMs = Math.max(
            slowest.cpuMs,
            (used.user + used.system) / 1000,
          );
          calls++;
        }
      });
      expect(run.status).toBe('READY');
      meter.reset();
      const single = process.cpuUsage(),
        singleStart = performance.now();
      await prepareSettlement(db, 'c', period);
      results.push({
        step: 'one more prepare call (READY)',
        wallMs: Math.round(performance.now() - singleStart),
        cpuMs: Math.round(
          (process.cpuUsage(single).user + process.cpuUsage(single).system) /
            1000,
        ),
        ...meter.usage(),
      });
      await measure('publish settlement', meter, () =>
        publishSettlement(db, 'c', run.id, 'alice', 'Scale test'),
      );
      const sizes = await f.first(`SELECT
        (SELECT MAX(length(body)) FROM stored_parts) AS max_part,
        (SELECT COUNT(*) FROM stored_parts WHERE kind='INITIALIZATION') AS init_parts,
        (SELECT COUNT(*) FROM stored_parts WHERE kind='SETTLEMENT_RESULT') AS result_parts,
        (SELECT MAX(length(state_json)) FROM settlement_inputs) AS state_json,
        (SELECT MAX(length(body_json)) FROM schedule_snapshots) AS schedule_json,
        (SELECT MAX(length(body_json)) FROM import_records) AS import_record,
        (SELECT MAX(length(body_json)) FROM import_chunks) AS import_chunk`);
      Object.assign(summary, {
        players,
        members,
        importBytesPerWeek: importBytes,
        prepareCalls: calls,
        slowestPrepareCall: slowest,
        stateBytes: bytes(state.serialized),
        stateParts: parts,
        sizes,
      });
    } finally {
      await f.close();
    }
  },
  3_600_000,
);
