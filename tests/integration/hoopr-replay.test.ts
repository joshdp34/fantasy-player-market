import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { clockDatabase } from '../helpers/clock-database';
import { app, type AppBindings } from '../../src/worker/app';
import { createSession, hash } from '../../src/worker/auth/security';
import { createMembership } from '../../src/worker/db/members';
import {
  completeImport,
  registerImport,
  sha256,
  stageChunk,
} from '../../src/worker/imports/service';
import {
  prepareInitialization,
  publishInitialization,
} from '../../src/worker/settlement/initialize';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';
import { runMarketJobs } from '../../src/worker/settlement/jobs';
import { addMarketPlayer } from '../../src/worker/settlement/players';
import { additionProposals } from '../../src/worker/admin/pool';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { runSimulation } from '../../scripts/simulation';
import { checkPublishedWeek } from '../helpers/replay-check';

/**
 * Opt-in: FPM_HOOPR_REPLAY names a folder holding schedule-2025.json,
 * schedule-2026.json and release-built weeks `2025-01` ... `2026-NN` from
 * scripts/hoopr-importer.R. The 2025-26 season (hoopR 2026) opens in week 8
 * and settles through its last regular-season week on a test clock, with
 * simulated members trading. Imports keep their records, but each game's
 * finalObservedAt becomes three hours after tip-off, as a live import would
 * record it, so observations exist at the simulated settlement time.
 */
const folder = process.env.FPM_HOOPR_REPLAY;
const SEASON = 2026,
  OPENING_WEEK = 8,
  SIMS = 12;

type ScheduleFile = {
  weekOneStartsOn: string;
  games: {
    id: string;
    week: number;
    kind: string;
    kickoffAt: string | null;
    status: string;
  }[];
  [key: string]: unknown;
};

let now = 0;
let db: D1Database, close: () => void, token: string;
const schedules = new Map<number, ScheduleFile>();
const setNow = (time: number) => {
  now = time;
  vi.setSystemTime(time);
};

beforeAll(async () => {
  if (!folder) return;
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const season of [SEASON - 1, SEASON])
    schedules.set(
      season,
      JSON.parse(
        await readFile(
          join(resolve(folder), `schedule-${season}.json`),
          'utf8',
        ),
      ),
    );
  ({ db, close } = await clockDatabase(() => now));
});
afterAll(() => {
  close?.();
  vi.useRealTimers();
});

const DAY = 86400000;
/** Monday 00:00 America/Chicago (06:00 UTC in the winter) of a week. */
const weekStart = (season: number, week: number) =>
  Date.parse(`${schedules.get(season)!.weekOneStartsOn}T06:00:00Z`) +
  (week - 1) * 7 * DAY;
const regular = (season: number, week: number) =>
  schedules
    .get(season)!
    .games.filter(
      (g) => g.week === week && g.kind === 'REGULAR' && g.kickoffAt !== null,
    );
const cutoff = (season: number, week: number) =>
  Math.min(...regular(season, week).map((g) => Date.parse(g.kickoffAt!)));

/** Stores the season's schedule as it would look at the test clock. */
async function uploadSchedule(season: number) {
  const data = structuredClone(schedules.get(season)!);
  data.retrievedAt = new Date(now - 60000).toISOString();
  for (const game of data.games) {
    if (game.kickoffAt === null || game.status !== 'SCHEDULED') continue;
    const tip = Date.parse(game.kickoffAt);
    game.status =
      tip + 3 * 3600000 <= now
        ? 'FINAL'
        : tip <= now
          ? 'IN_PROGRESS'
          : 'SCHEDULED';
  }
  return storeSchedule(db, data);
}

/** Uploads a built week as the automatic importer would. */
async function uploadWeek(season: number, week: number) {
  const dir = join(
    resolve(folder!),
    `${season}-${String(week).padStart(2, '0')}`,
  );
  const manifest = JSON.parse(
    await readFile(join(dir, 'manifest.json'), 'utf8'),
  );
  const bodies: string[] = [];
  for (let index = 0; index < manifest.chunks.length; index++) {
    const chunk = JSON.parse(
      await readFile(
        join(dir, `chunk-${String(index).padStart(2, '0')}.json`),
        'utf8',
      ),
    );
    for (const record of chunk.records)
      for (const row of record.games)
        if (row.game.kickoffAt && row.game.finalObservedAt)
          row.game.finalObservedAt = new Date(
            Math.min(
              Date.parse(row.game.kickoffAt) + 3 * 3600000,
              now - 120000,
            ),
          ).toISOString();
    const body = JSON.stringify(chunk);
    bodies.push(body);
    manifest.chunks[index] = {
      ...manifest.chunks[index],
      sha256: await sha256(body),
      bytes: new TextEncoder().encode(body).byteLength,
    };
  }
  manifest.retrievedAt = new Date(now - 60000).toISOString();
  const { id } = await registerImport(db, manifest);
  for (const [index, body] of bodies.entries())
    await stageChunk(db, id, index, body);
  await completeImport(db, id, 'github-actions:nflverse');
  return { id, bodies };
}

async function call(path: string, body?: unknown) {
  const env: AppBindings = {
    DB: db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  const response = await app.request(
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
  if (!response.ok)
    throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json() as Promise<Record<string, unknown>>;
}

it.skipIf(!folder)(
  'replays the 2025-26 basketball season from week 8',
  async () => {
    const log = (message: string) => console.log(`[replay] ${message}`);
    const finalWeek = Math.max(
      ...schedules
        .get(SEASON)!
        .games.filter((g) => g.kind === 'REGULAR')
        .map((g) => g.week),
    );
    const previousFinal = Math.max(
      ...schedules
        .get(SEASON - 1)!
        .games.filter((g) => g.kind === 'REGULAR')
        .map((g) => g.week),
    );

    // History: the previous regular season and this season's weeks before
    // the opening week, uploaded early on the opening Monday.
    setNow(weekStart(SEASON, OPENING_WEEK) + 3 * 3600000);
    const historyIds: string[] = [];
    const weekBodies = new Map<string, string[]>();
    for (let week = 1; week <= previousFinal; week++) {
      const { id, bodies } = await uploadWeek(SEASON - 1, week);
      historyIds.push(id);
      weekBodies.set(`${SEASON - 1}:${week}`, bodies);
    }
    for (let week = 1; week < OPENING_WEEK; week++) {
      const { id, bodies } = await uploadWeek(SEASON, week);
      historyIds.push(id);
      weekBodies.set(`${SEASON}:${week}`, bodies);
    }
    await uploadSchedule(SEASON - 1);
    log(`uploaded ${historyIds.length} history weeks`);

    setNow(weekStart(SEASON, OPENING_WEEK) + 3.5 * 3600000);
    await uploadSchedule(SEASON);
    await db
      .prepare(
        "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,role) VALUES('admin','admin@example.test','Admin','replay_admin','test','admin','admin')",
      )
      .run();
    ({ token } = await createSession(db, 'admin'));
    const created = (await call('competitions', {
      name: 'Replay 2025-26',
      description: 'Basketball replay',
      league: 'NCAAM',
      season: SEASON,
      startsAt: now,
      percentileBp: 5000,
      minimumPopulation: 1,
    })) as { id: string };
    const competitionId = created.id;
    const competition = await db
      .prepare(
        'SELECT sport,league,final_week AS finalWeek FROM competitions WHERE id=?',
      )
      .bind(competitionId)
      .first();
    expect(competition).toEqual({
      sport: 'basketball',
      league: 'NCAAM',
      finalWeek,
    });
    const eligible = (await call(
      `competitions/${competitionId}/pool/eligible`,
    )) as { candidates: { games: number; averageMinutes: number }[] };
    expect(eligible.candidates.length).toBeGreaterThan(500);
    for (const candidate of eligible.candidates) {
      expect(candidate.games).toBeGreaterThanOrEqual(5);
      expect(candidate.averageMinutes).toBeGreaterThanOrEqual(15);
    }
    const filled = (await call(
      `competitions/${competitionId}/pool/fill`,
      {},
    )) as { poolSize: number };
    log(`pool of ${filled.poolSize} players`);

    const preview = await prepareInitialization(db, competitionId, {
      week: OPENING_WEEK,
      historyImportIds: historyIds,
      noHistory: [],
    });
    await publishInitialization(
      db,
      competitionId,
      preview.id,
      'admin',
      'Replay',
    );
    const medians = await db
      .prepare(
        "SELECT json_extract(body_json,'$.snapshot.positionalMedians') AS m FROM market_initializations WHERE competition_id=?",
      )
      .bind(competitionId)
      .first<{ m: string }>();
    expect(
      (JSON.parse(medians!.m) as { position: string }[])
        .map((m) => m.position)
        .sort(),
    ).toEqual(['C', 'F', 'G']);

    for (let index = 0; index < SIMS; index++) {
      const id = `sim-${String(index).padStart(3, '0')}`;
      await db
        .prepare(
          "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,is_sim) VALUES(?,?,?,?,'sim',?,1)",
        )
        .bind(id, `${id}@sim.invalid`, id, id.replace('-', '_'), id)
        .run();
      await createMembership(db, { competitionId, userId: id });
    }

    let added: string | null = null;
    const historyStarts = new Map<string, number>();
    for (let week = OPENING_WEEK; week <= finalWeek; week++) {
      // Trades an hour before the first tip-off.
      setNow(Math.max(now + 60000, cutoff(SEASON, week) - 3600000));
      await uploadSchedule(SEASON);
      await runMarketJobs(db);
      const trades = await runSimulation(db, { competitionId, concurrency: 1 });
      // Queued orders (D28) after the cutoff.
      setNow(cutoff(SEASON, week) + 60000);
      await uploadSchedule(SEASON);
      await runMarketJobs(db);
      const orders = await runSimulation(db, { competitionId, concurrency: 1 });
      expect([trades.mode, orders.mode]).toEqual(['TRADES', 'ORDERS']);
      if (week === OPENING_WEEK + 4) {
        // D21 with D33 item 5: a player who reached the threshold after
        // initialization joins at the next published settlement.
        const { proposals } = await additionProposals(db, competitionId);
        expect(proposals.length).toBeGreaterThan(0);
        added = proposals[0]!.playerId;
        await addMarketPlayer(db, competitionId, added, 'admin', 'Replay');
      }

      // Settle the Monday after the week, before the next week's first game.
      const after =
        week < finalWeek
          ? Math.min(
              weekStart(SEASON, week + 1) + 4 * 3600000,
              cutoff(SEASON, week + 1) - 2 * 3600000,
            )
          : weekStart(SEASON, week + 1) + 4 * 3600000;
      setNow(after);
      const { bodies } = await uploadWeek(SEASON, week);
      weekBodies.set(`${SEASON}:${week}`, bodies);
      await uploadSchedule(SEASON);
      const period = await db
        .prepare('SELECT current_period_id AS id FROM competitions WHERE id=?')
        .bind(competitionId)
        .first<{ id: string }>();
      const settlement = await prepareSettlement(db, competitionId, period!.id);
      await publishSettlement(
        db,
        competitionId,
        settlement.id,
        'admin',
        'Replay',
      );
      await runMarketJobs(db);
      const checked = await checkPublishedWeek(
        db,
        competitionId,
        `price:${settlement.id}`,
        weekBodies,
        historyStarts,
      );
      log(
        `week ${week}: ${trades.purchases + trades.sales} trades, ${orders.purchases + orders.sales} orders, ${checked.prices} prices, ${checked.rated} ratings checked`,
      );
      if (added && week === OPENING_WEEK + 4) {
        const entry = await db
          .prepare(
            'SELECT entry_week AS week FROM player_additions WHERE competition_id=? AND player_id=?',
          )
          .bind(competitionId, added)
          .first<{ week: number }>();
        expect(entry).toEqual({ week });
        historyStarts.set(added, weekStart(SEASON, week + 1));
      }
    }

    const done = await db
      .prepare(
        `SELECT c.status,(SELECT COUNT(*) FROM cash_reconciliation WHERE difference_cents<>0)
        +(SELECT COUNT(*) FROM holdings_reconciliation WHERE quantity_difference<>0 OR cost_basis_difference_cents<>0) AS errors,
        (SELECT COUNT(*) FROM trades t WHERE t.competition_id=c.id) AS trades FROM competitions c WHERE c.id=?`,
      )
      .bind(competitionId)
      .first<{ status: string; errors: number; trades: number }>();
    log(JSON.stringify(done));
    expect(done).toMatchObject({ status: 'COMPLETED', errors: 0 });
    expect(done!.trades).toBeGreaterThan(0);
  },
  3_600_000,
);
