import { afterEach, beforeEach, expect, it } from 'vitest';
import { settlementDatabase, playerId } from '../helpers/settlement-database';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';
import { app, type AppBindings } from '../../src/worker/app';
import { hash, createSession } from '../../src/worker/auth/security';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { runMarketJobs } from '../../src/worker/settlement/jobs';
import {
  changeMarketState,
  refreshMarketDeadline,
} from '../../src/worker/settlement/lifecycle';
import { createMembership } from '../../src/worker/db/members';
import {
  registerImport,
  stageChunk,
  completeImport,
  sha256,
} from '../../src/worker/imports/service';
import type {
  ImportRecord,
  ImportManifest,
} from '../../src/shared/import-contract';

let f: Awaited<ReturnType<typeof settlementDatabase>>;
beforeEach(async () => {
  f = await settlementDatabase();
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
async function ready() {
  await f.lock();
  return prepareSettlement(f.db, 'a', 'p-a');
}
async function correctedImport(
  change: (record: ImportRecord) => ImportRecord[],
) {
  const source = await f.first(
    'SELECT manifest_json FROM data_imports WHERE id=?',
    f.currentImport,
  );
  const row = await f.first(
    'SELECT body_json FROM import_records WHERE import_id=?',
    f.currentImport,
  );
  const body = JSON.stringify({
    records: change(JSON.parse(String(row!.body_json)) as ImportRecord),
  });
  const manifest = {
    ...JSON.parse(String(source!.manifest_json)),
    mode: 'MANUAL',
    // Newer than the player row, whose timestamp has whole-second precision.
    retrievedAt: new Date().toISOString(),
    chunks: [
      {
        sha256: await sha256(body),
        bytes: new TextEncoder().encode(body).byteLength,
        rows: JSON.parse(body).records.length,
      },
    ],
  } as ImportManifest;
  const result = await registerImport(f.db, manifest);
  await stageChunk(f.db, result.id, 0, body);
  await completeImport(f.db, result.id, 'test');
  return result.id;
}
it('keeps published reads consistent and private while preparation is staged', async () => {
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a', 1);
  const before = await call('competitions/a/market');
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({
    priceVersionId: 'v-a',
    standings: [],
    prices: [{ priceCents: 7000 }],
  });
  await prepareSettlement(f.db, 'a', 'p-a');
  // Migration 0017: the frozen result is kept in stored parts.
  expect(
    await f.first(
      'SELECT result_json FROM settlement_inputs WHERE run_id=?',
      preview.id,
    ),
  ).toEqual({ result_json: '{"stored":{"parts":1}}' });
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Reviewed');
  const published = (await (await call('competitions/a/market')).json()) as {
    prices: {
      playerId: string;
      teamName: string | null;
      recentGames: { points: number; kickoffAt: string }[];
    }[];
  };
  expect(published).toMatchObject({
    priceVersionId: `price:${preview.id}`,
    standings: [{ rank: 1, totalCents: 1000000 }],
  });
  // Each market row lists the points of the games behind its price, newest
  // first, from the stored explanation. NFL teams have no stored names.
  const stored = (await f.first(
    "SELECT explanation_json FROM market_prices WHERE competition_id='a' AND price_version_id=? AND player_id=?",
    `price:${preview.id}`,
    published.prices[0]!.playerId,
  )) as { explanation_json: string };
  const observations = (
    JSON.parse(stored.explanation_json) as {
      observations: { fantasyPoints: number; kickoffAt: string }[];
    }
  ).observations;
  expect(observations.length).toBeGreaterThan(0);
  expect(published.prices[0]!.recentGames).toEqual(
    observations.map((o) => ({
      points: o.fantasyPoints,
      kickoffAt: o.kickoffAt,
    })),
  );
  expect(published.prices[0]!.teamName).toBeNull();
  await f.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='alice'",
  );
  expect((await call('competitions/a/market')).status).toBe(200);
  f.session = await createSession(f.db, 'bob');
  expect((await call('competitions/a/market')).status).toBe(404);
  expect(
    (await call(`admin/competitions/a/market/previews/${preview.id}`)).status,
  ).toBe(403);
});
it('resumes after a failed portfolio batch without duplicating staged prices', async () => {
  await f.lock();
  const preview = await prepareSettlement(f.db, 'a', 'p-a', 1);
  await f.run(
    "CREATE TRIGGER fail_portfolio BEFORE INSERT ON portfolio_snapshots BEGIN SELECT RAISE(ABORT,'injected portfolio failure'); END",
  );
  await expect(prepareSettlement(f.db, 'a', 'p-a')).rejects.toThrow(
    'injected portfolio failure',
  );
  await f.run('DROP TRIGGER fail_portfolio');
  const resumed = await prepareSettlement(f.db, 'a', 'p-a');
  expect(resumed.id).toBe(preview.id);
  expect(resumed.status).toBe('READY');
  expect(
    await f.first(
      'SELECT COUNT(*) n FROM market_prices WHERE price_version_id=?',
      `price:${preview.id}`,
    ),
  ).toEqual({ n: 1 });
});
it('leaves the next market locked if delayed publication misses its cutoff', async () => {
  f.schedule.games[1]!.kickoffAt = new Date(Date.now() - 3600000).toISOString();
  f.schedule.retrievedAt = new Date().toISOString();
  await storeSchedule(f.db, f.schedule);
  const preview = await ready();
  await publishSettlement(
    f.db,
    'a',
    preview.id,
    'alice',
    'Delayed data reviewed',
  );
  expect(
    await f.first(
      'SELECT status FROM market_periods WHERE id=?',
      `next:${preview.id}`,
    ),
  ).toEqual({ status: 'LOCKED' });
});
it('finishes the competition after week 18 without creating another period', async () => {
  await f.close();
  f = await settlementDatabase(18);
  const preview = await ready();
  expect(preview.result.next).toBeNull();
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Final settlement');
  expect(await f.first("SELECT status FROM competitions WHERE id='a'")).toEqual(
    { status: 'COMPLETED' },
  );
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM market_periods WHERE competition_id='a'",
    ),
  ).toEqual({ n: 1 });
});
it('blocks missing statistics and treats confirmed unused participation as a zero observation', async () => {
  await correctedImport((row) => [{ ...row, stats: null }]);
  await f.lock();
  await expect(prepareSettlement(f.db, 'a', 'p-a')).rejects.toThrow(
    'statistics',
  );
  await correctedImport((row) => [
    {
      ...row,
      participation: 'DID_NOT_PLAY',
      stats: null,
      evidence: {
        kind: 'MANUAL',
        reference: 'https://example.test/status',
        detail: 'Confirmed active but unused',
        reason: 'Reviewed game participation',
      },
    },
  ]);
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(preview.result.prices[0]!.observations[0]).toMatchObject({
    fantasyPoints: 0,
    participation: 'DID_NOT_PLAY',
  });
});
it('adds no observation for a released player with explicit no-game evidence', async () => {
  await correctedImport((row) => [
    { ...row, player: { ...row.player, id: '00-0000001' } },
    {
      ...row,
      player: { ...row.player, team: 'FA' },
      game: null,
      stats: null,
      participation: 'NO_GAME',
      evidence: {
        kind: 'MANUAL',
        reference: 'https://example.test/release',
        detail: 'Released with no scheduled team game',
        reason: 'Reviewed roster and schedule',
      },
    },
  ]);
  const preview = await ready();
  expect(
    await f.first('SELECT status FROM players WHERE id=?', playerId),
  ).toEqual({ status: 'RELEASED' });
  expect(preview.result.prices[0]!.observations).toHaveLength(1);
  expect(preview.result.prices[0]!.observations[0]!.season).toBe(2025);
});
it('invalidates a ready preview after a corrected data revision', async () => {
  const preview = await ready();
  await correctedImport((row) => [
    { ...row, stats: { ...row.stats!, passing_yards: 250 } },
  ]);
  await expect(
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Old data'),
  ).rejects.toThrow('market_inputs_current');
  const corrected = await prepareSettlement(f.db, 'a', 'p-a');
  expect(corrected.id).not.toBe(preview.id);
  expect(corrected.result.prices[0]!.observations[0]!.fantasyPoints).toBe(10);
});
it('allows pause and resume only before cutoff and blocks stale schedule trades', async () => {
  f.schedule.games[0]!.status = 'SCHEDULED';
  f.schedule.games[0]!.kickoffAt = new Date(Date.now() + 1800000).toISOString();
  f.schedule.retrievedAt = new Date().toISOString();
  await storeSchedule(f.db, f.schedule);
  expect(
    await changeMarketState(f.db, 'a', 'alice', 'pause', 'Review schedule'),
  ).toEqual({ status: 'PAUSED' });
  expect(
    await changeMarketState(f.db, 'a', 'alice', 'resume', 'Schedule reviewed'),
  ).toEqual({ status: 'OPEN' });
  await f.run("UPDATE market_periods SET schedule_expires_at=1 WHERE id='p-a'");
  const trade = await call('competitions/a/trades/buy', {
    playerId,
    priceVersionId: 'v-a',
    quantity: 1,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(await trade.json()).toMatchObject({
    error: { code: 'STALE_SCHEDULE' },
  });
});
it('resumes preparation, publishes a complete week once, and freezes next ownership', async () => {
  const trade = await call('competitions/a/trades/buy', {
    playerId,
    priceVersionId: 'v-a',
    quantity: 5,
    idempotencyKey: crypto.randomUUID(),
  });
  expect(await trade.json()).toMatchObject({ allowed: true });
  await f.lock();
  const first = await prepareSettlement(f.db, 'a', 'p-a', 1);
  expect(first.status).toBe('PREPARING');
  expect(
    await f.first(
      "SELECT active_price_version_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({ active_price_version_id: 'v-a' });
  const preview = await prepareSettlement(f.db, 'a', 'p-a');
  expect(preview.id).toBe(first.id);
  expect(preview.status).toBe('READY');
  expect(preview.result.prices[0]).toMatchObject({
    finalPriceCents: 7035,
    sharesBought: 5,
    startingSharesOutstanding: 0,
  });
  expect(preview.result.portfolios[0]).toMatchObject({
    cashCents: 965000,
    holdingsCents: 35175,
    totalCents: 1000175,
    rank: 1,
  });
  const route = `admin/competitions/a/market/previews/${preview.id}/publish`;
  const published = await call(route, {
    reason: 'Reviewed exact weekly preview',
  });
  expect(await published.json()).toMatchObject({ status: 'PUBLISHED' });
  expect((await call(route, { reason: 'Retry' })).status).toBe(200);
  expect((await prepareSettlement(f.db, 'a', 'p-a')).id).toBe(preview.id);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM market_periods WHERE competition_id='a'",
    ),
  ).toEqual({ n: 2 });
  expect(
    await f.first(
      'SELECT status FROM market_periods WHERE id=?',
      `next:${preview.id}`,
    ),
  ).toEqual({ status: 'OPEN' });
  expect(
    await f.first(
      'SELECT quantity FROM period_opening_ownership WHERE market_period_id=?',
      `next:${preview.id}`,
    ),
  ).toEqual({ quantity: 5 });
});
it('rejects changed inputs after preview and creates a new exact preview', async () => {
  const preview = await ready();
  await createMembership(f.db, { competitionId: 'a', userId: 'bob' });
  await expect(
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
  ).rejects.toThrow('market_inputs_current');
  const next = await prepareSettlement(f.db, 'a', 'p-a');
  expect(next.id).not.toBe(preview.id);
  expect(next.result.portfolios.map((p) => p.rank)).toEqual([1, 1]);
  await publishSettlement(
    f.db,
    'a',
    next.id,
    'alice',
    'Reviewed new membership',
  );
});
it('rejects a preview after holdings or the schedule snapshot change', async () => {
  // Compared inputs carry trade and ledger counts, reconciliation counts and
  // the schedule snapshot ID instead of every holding and game.
  const preview = await ready();
  await f.run(
    "INSERT INTO holdings(competition_id,user_id,player_id,quantity,total_cost_basis_cents,updated_at) VALUES('a','alice',?,1,7000,1)",
    playerId,
  );
  await expect(
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
  ).rejects.toThrow('market_inputs_current');
  await f.run("DELETE FROM holdings WHERE competition_id='a'");
  const next = await prepareSettlement(f.db, 'a', 'p-a');
  expect(next.id).toBe(preview.id);
  await storeSchedule(f.db, {
    ...f.schedule,
    retrievedAt: new Date().toISOString(),
  });
  await expect(
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
  ).rejects.toThrow('market_inputs_current');
  const fresh = await prepareSettlement(f.db, 'a', 'p-a');
  expect(fresh.id).not.toBe(preview.id);
  await publishSettlement(f.db, 'a', fresh.id, 'alice', 'Reviewed schedule');
});
it('rolls back a failed publication and succeeds on retry', async () => {
  const preview = await ready();
  await f.run(
    "CREATE TRIGGER fail_publish BEFORE INSERT ON audit_logs WHEN NEW.action='SETTLEMENT_PUBLISHED' BEGIN SELECT RAISE(ABORT,'injected failure'); END",
  );
  await expect(
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
  ).rejects.toThrow('injected failure');
  expect(
    await f.first(
      "SELECT active_price_version_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({ active_price_version_id: 'v-a' });
  expect(
    await f.first('SELECT status FROM settlement_runs WHERE id=?', preview.id),
  ).toEqual({ status: 'READY' });
  await f.run('DROP TRIGGER fail_publish');
  await publishSettlement(f.db, 'a', preview.id, 'alice', 'Review');
});
it('fences concurrent publishers and returns the same receipt on retry', async () => {
  const preview = await ready();
  const results = await Promise.allSettled([
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
    publishSettlement(f.db, 'a', preview.id, 'alice', 'Review'),
  ]);
  expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
  expect(
    (await publishSettlement(f.db, 'a', preview.id, 'alice', 'Retry'))
      .priceVersionId,
  ).toBe(`price:${preview.id}`);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM audit_logs WHERE action='SETTLEMENT_PUBLISHED'",
    ),
  ).toEqual({ n: 1 });
});
it('keeps delayed and canceled games locked and rejects missing final evidence', async () => {
  await f.lock();
  for (const status of ['POSTPONED', 'CANCELLED', 'IN_PROGRESS'] as const) {
    f.schedule.games[0]!.status = status;
    f.schedule.retrievedAt = new Date(Date.now() + 1).toISOString();
    await storeSchedule(f.db, f.schedule);
    await expect(prepareSettlement(f.db, 'a', 'p-a')).rejects.toThrow();
  }
  expect(
    await f.first(
      "SELECT active_price_version_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({ active_price_version_id: 'v-a' });
});
it('Cron prepares, publishes once ready (D36) and records its checkpoint', async () => {
  await f.lock();
  await runMarketJobs(f.db);
  await runMarketJobs(f.db);
  const run = (await f.first(
    "SELECT id,status FROM settlement_runs WHERE competition_id='a'",
  )) as { id: string; status: string };
  expect(run.status).toBe('PUBLISHED');
  expect(
    await f.first(
      "SELECT active_price_version_id FROM competitions WHERE id='a'",
    ),
  ).toEqual({ active_price_version_id: `price:${run.id}` });
  expect(
    await f.first(
      "SELECT actor_user_id,reason FROM audit_logs WHERE action='SETTLEMENT_PUBLISHED'",
    ),
  ).toEqual({
    actor_user_id: null,
    reason: 'Published automatically when the settlement was ready (D36)',
  });
  expect(
    await f.first(
      "SELECT attempts,json_extract(checkpoint_json,'$.status') AS status FROM job_checkpoints WHERE id='market-job:p-a'",
    ),
  ).toEqual({ attempts: 1, status: 'PUBLISHED' });
  // D35: publication sets a lock for every player in the new week.
  const locks = (await f.first(
    "SELECT p.player_locks_at IS NOT NULL AS set_,(SELECT COUNT(*) FROM period_player_locks l WHERE l.market_period_id=p.id) AS n,(SELECT COUNT(*) FROM competition_players WHERE competition_id='a') AS players FROM competitions c JOIN market_periods p ON p.id=c.current_period_id WHERE c.id='a'",
  )) as { set_: number; n: number; players: number };
  expect(locks.set_).toBe(1);
  expect(locks.n).toBe(locks.players);
  expect(locks.n).toBeGreaterThan(0);
});
it('Cron repeats preparation only after new inputs or an hour', async () => {
  // The fixture's other competition has its own checkpoint.
  const tick = async () => {
    await runMarketJobs(f.db);
    const row = await f.first(
      "SELECT attempts FROM job_checkpoints WHERE id='market-job:p-a'",
    );
    return (row as { attempts: number }).attempts;
  };
  // A failing publication leaves the preview ready, so the job keeps
  // checking it on the same terms as before D36.
  await f.run(
    "CREATE TRIGGER fail_publish BEFORE INSERT ON audit_logs WHEN NEW.action='SETTLEMENT_PUBLISHED' BEGIN SELECT RAISE(ABORT,'injected failure'); END",
  );
  await f.lock();
  expect(await tick()).toBe(1);
  expect(await tick()).toBe(1);

  f.schedule.retrievedAt = new Date(Date.now() + 1).toISOString();
  await storeSchedule(f.db, f.schedule);
  expect(await tick()).toBe(2);
  expect(await tick()).toBe(2);

  await f.run(
    "UPDATE job_checkpoints SET updated_at=updated_at-3600001 WHERE id='market-job:p-a'",
  );
  expect(await tick()).toBe(3);
  expect(await tick()).toBe(3);

  // A preparation that is still writing chunks continues on the next tick.
  await f.run(
    "UPDATE job_checkpoints SET status='RUNNING' WHERE id='market-job:p-a'",
  );
  expect(await tick()).toBe(4);
});
it('Cron waits for a completed import of the locked week', async () => {
  await f.lock();
  // Point the period at a week with no import. Its identity is normally frozen.
  await f.run('DROP TRIGGER period_identity_immutable');
  await f.run("UPDATE market_periods SET week=week+1 WHERE id='p-a'");
  await runMarketJobs(f.db);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM job_checkpoints WHERE id='market-job:p-a'",
    ),
  ).toEqual({ n: 0 });
});
it('never reopens an elapsed cutoff after a later reschedule', async () => {
  await f.lock();
  // The first refresh sets the player locks (D35); the week's only game has
  // started, so the week stays closed.
  await refreshMarketDeadline(f.db, 'a');
  const before = await f.first(
    "SELECT status,closes_at,player_locks_at FROM market_periods WHERE id='p-a'",
  );
  expect(before).toMatchObject({ status: 'LOCKED', closes_at: f.cutoff });
  const locks = await f.first(
    "SELECT COUNT(*) n,MAX(locks_at) latest FROM period_player_locks WHERE market_period_id='p-a'",
  );
  f.schedule.games[0]!.kickoffAt = new Date(
    Date.now() + 86400000,
  ).toISOString();
  f.schedule.games[0]!.status = 'SCHEDULED';
  f.schedule.retrievedAt = new Date().toISOString();
  await storeSchedule(f.db, f.schedule);
  await refreshMarketDeadline(f.db, 'a');
  await expect(
    changeMarketState(f.db, 'a', 'alice', 'resume', 'Later kickoff'),
  ).rejects.toThrow();
  expect(
    await f.first(
      "SELECT status,closes_at,player_locks_at FROM market_periods WHERE id='p-a'",
    ),
  ).toEqual(before);
  expect(
    await f.first(
      "SELECT COUNT(*) n,MAX(locks_at) latest FROM period_player_locks WHERE market_period_id='p-a'",
    ),
  ).toEqual(locks);
  await expect(
    f.run(
      "UPDATE period_player_locks SET locks_at=locks_at+1 WHERE market_period_id='p-a'",
    ),
  ).rejects.toThrow('player lock cannot be extended');
});
it('enforces an earlier schedule cutoff immediately without waiting for Cron', async () => {
  f.schedule.games[0]!.kickoffAt = new Date(Date.now() - 1000).toISOString();
  f.schedule.games[0]!.status = 'SCHEDULED';
  await storeSchedule(f.db, f.schedule);
  expect(
    await f.first("SELECT status,closes_at FROM market_periods WHERE id='p-a'"),
  ).toEqual({
    status: 'LOCKED',
    closes_at: Date.parse(f.schedule.games[0]!.kickoffAt!),
  });
  f.schedule.games[0]!.kickoffAt = new Date(
    Date.now() + 86400000,
  ).toISOString();
  f.schedule.retrievedAt = new Date().toISOString();
  await storeSchedule(f.db, f.schedule);
  expect(
    await f.first("SELECT status FROM market_periods WHERE id='p-a'"),
  ).toEqual({ status: 'LOCKED' });
});
it('requires the import credential for calendar writes and never grants publication permission', async () => {
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    IMPORT_TOKEN: 'a'.repeat(40),
  };
  const path = '/api/imports/schedule';
  expect(
    (
      await app.request(
        path,
        {
          method: 'POST',
          body: JSON.stringify(f.schedule),
          headers: { 'Content-Type': 'application/json' },
        },
        env,
      )
    ).status,
  ).toBe(401);
  const headers = {
    Authorization: `Bearer ${env.IMPORT_TOKEN}`,
    'Content-Type': 'application/json',
  };
  expect(
    (
      await app.request(
        '/api/imports/schedule/due?season=2026',
        { headers },
        env,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request(
        path,
        { method: 'POST', body: JSON.stringify(f.schedule), headers },
        env,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request(
        '/api/admin/competitions/a/market/prepare',
        { method: 'POST', body: JSON.stringify({ periodId: 'p-a' }), headers },
        env,
      )
    ).status,
  ).toBe(401);
});
