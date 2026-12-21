import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { executeTrade, previewTrade } from '../../src/worker/trading/service';
import { fillPendingOrders, placeOrder } from '../../src/worker/trading/orders';
import { refreshMarketDeadline } from '../../src/worker/settlement/lifecycle';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { freezeOpeningOwnership } from '../../src/worker/db/periods';
import type { AuthSession } from '../../src/worker/auth/security';

// D35: each player locks at his team's first game of the week.
let f: Awaited<ReturnType<typeof tradingDatabase>>;
let session: AuthSession;
const HOUR = 3600000;
beforeEach(async () => {
  f = await tradingDatabase({ playerIds: ['qb', 'rb', 'te'] });
  session = {
    user: {
      id: 'alice',
      email: 'alice@example.test',
      display_name: 'Alice',
      username: 'alice_fpm',
      role: 'user',
    },
    tokenHash: f.session.tokenHash,
    csrfToken: '',
    expiresAt: Date.now() + 60000,
  };
});
afterEach(async () => {
  await f?.close();
});
const trade = (playerId: string, key: string) =>
  executeTrade(f.db, 'a', session, {
    side: 'BUY',
    playerId,
    priceVersionId: 'v-a',
    quantity: 1,
    idempotencyKey: key,
  });
const order = (playerId: string) =>
  placeOrder(f.db, 'a', session, {
    side: 'BUY',
    playerId,
    quantity: 2,
    idempotencyKey: `order-${playerId}`,
  });

/** Sets locks directly: qb's game has started, rb's is ahead, te has none. */
async function setLocks() {
  const now = Date.now();
  await f.run(
    "UPDATE market_periods SET player_locks_at=?,closes_at=? WHERE id='p-a'",
    now,
    now + 2 * HOUR,
  );
  await f.run(
    "INSERT INTO period_player_locks(competition_id,market_period_id,player_id,locks_at) VALUES('a','p-a','qb',?),('a','p-a','rb',?)",
    now - 1000,
    now + HOUR,
  );
}

it('trades open players and takes orders for locked ones', async () => {
  // Before the locks are set, every player locks when the week closes.
  expect((await trade('qb', 'before')).quantity).toBe(1);
  await setLocks();

  const preview = await previewTrade(f.db, 'a', session, {
    side: 'BUY',
    playerId: 'qb',
    priceVersionId: 'v-a',
    quantity: 1,
  });
  expect(preview.violations.map((v) => v.code)).toEqual(['PLAYER_LOCKED']);
  await expect(trade('qb', 'locked')).rejects.toMatchObject({
    code: 'PLAYER_LOCKED',
  });
  // A player missing from the locks is locked once they are set.
  await expect(trade('te', 'missing')).rejects.toMatchObject({
    code: 'PLAYER_LOCKED',
  });
  expect((await trade('rb', 'open')).quantity).toBe(1);

  // Orders are for locked players; an open player is traded directly.
  expect((await order('qb')).status).toBe('PENDING');
  await expect(order('rb')).rejects.toMatchObject({
    code: 'ORDERS_UNAVAILABLE',
  });
  // Nothing fills while the week is still open.
  expect(await fillPendingOrders(f.db, 'a')).toEqual({
    filled: 0,
    rejected: 0,
    waiting: 0,
  });
});

it('fills an order only once its player is open in a later week', async () => {
  await setLocks();
  await order('qb');
  await f.run("UPDATE market_periods SET status='LOCKED' WHERE id='p-a'");
  await f.run(
    "INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES('p2','a',2,2026,2,1,1,?,'v-a')",
    Date.now() + 2 * HOUR,
  );
  await freezeOpeningOwnership(f.db, { competitionId: 'a', periodId: 'p2' });
  await f.run("UPDATE market_periods SET status='SETTLING' WHERE id='p-a'");
  await f.run("UPDATE market_periods SET status='COMPLETED' WHERE id='p-a'");
  await f.run("UPDATE market_periods SET status='OPEN' WHERE id='p2'");
  await f.run("UPDATE competitions SET current_period_id='p2' WHERE id='a'");
  // qb is locked again in the new week, so his order waits.
  await f.run(
    "UPDATE market_periods SET player_locks_at=? WHERE id='p2'",
    Date.now(),
  );
  await f.run(
    "INSERT INTO period_player_locks(competition_id,market_period_id,player_id,locks_at) VALUES('a','p2','qb',?),('a','p2','rb',?),('a','p2','te',?)",
    Date.now() - 1000,
    Date.now() + HOUR,
    Date.now() + HOUR,
  );
  expect(await fillPendingOrders(f.db, 'a')).toEqual({
    filled: 0,
    rejected: 0,
    waiting: 0,
  });
  expect(
    await f.first("SELECT status FROM pending_orders WHERE player_id='qb'"),
  ).toEqual({ status: 'PENDING' });
});

it('sets locks once from the schedule and reopens a week that locked at its first game', async () => {
  const now = Date.now();
  await f.run("UPDATE players SET team='KC' WHERE id='qb'");
  await f.run("UPDATE players SET team='DAL' WHERE id='rb'");
  // te has no team, so he locks when the week closes.
  const schedule = {
    season: 2026,
    retrievedAt: new Date(now).toISOString(),
    source: 'https://example.test/schedule',
    complete: true,
    games: [
      {
        id: 'thu',
        week: 1,
        homeTeam: 'KC',
        awayTeam: 'BUF',
        kickoffAt: new Date(now - HOUR).toISOString(),
        status: 'IN_PROGRESS',
      },
      {
        id: 'sun',
        week: 1,
        homeTeam: 'DAL',
        awayTeam: 'NYG',
        kickoffAt: new Date(now + 3 * HOUR).toISOString(),
        status: 'SCHEDULED',
      },
    ],
  };
  // The week locked at its first game, before player locks existed.
  await f.run(
    "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
    now - HOUR,
  );
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  expect(
    await f.first(
      "SELECT status,closes_at,player_locks_at IS NOT NULL AS set_ FROM market_periods WHERE id='p-a'",
    ),
  ).toEqual({ status: 'OPEN', closes_at: now + 3 * HOUR, set_: 1 });
  expect(
    (
      await f.db
        .prepare(
          "SELECT player_id,locks_at FROM period_player_locks WHERE market_period_id='p-a' ORDER BY player_id",
        )
        .all()
    ).results,
  ).toEqual([
    { player_id: 'qb', locks_at: now - HOUR },
    { player_id: 'rb', locks_at: now + 3 * HOUR },
    { player_id: 'te', locks_at: now + 3 * HOUR },
  ]);
  await expect(trade('qb', 'started')).rejects.toMatchObject({
    code: 'PLAYER_LOCKED',
  });
  expect((await trade('rb', 'ahead')).quantity).toBe(1);

  // An earlier kickoff tightens the lock; a later one changes nothing.
  schedule.games[1]!.kickoffAt = new Date(now + 2 * HOUR).toISOString();
  schedule.retrievedAt = new Date(now + 1).toISOString();
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  schedule.games[1]!.kickoffAt = new Date(now + 5 * HOUR).toISOString();
  schedule.retrievedAt = new Date(now + 2).toISOString();
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  expect(
    await f.first(
      "SELECT p.closes_at,l.locks_at FROM market_periods p JOIN period_player_locks l ON l.market_period_id=p.id AND l.player_id='rb' WHERE p.id='p-a'",
    ),
  ).toEqual({ closes_at: now + 2 * HOUR, locks_at: now + 2 * HOUR });

  // The locks are set once.
  await expect(
    f.run("UPDATE market_periods SET player_locks_at=1 WHERE id='p-a'"),
  ).rejects.toThrow('player locks are already set');
});

it('does not reopen a week that has a settlement run', async () => {
  const now = Date.now();
  await f.run(
    "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
    now - HOUR,
  );
  await f.run(
    "INSERT INTO settlement_runs(id,competition_id,market_period_id,settings_version,input_fingerprint) VALUES('r','a','p-a',1,'x')",
  );
  await expect(
    f.run(
      "UPDATE market_periods SET player_locks_at=?,closes_at=?,status='OPEN' WHERE id='p-a'",
      now,
      now + HOUR,
    ),
  ).rejects.toThrow();
});

it('resumes a stale-schedule pause after a fresh schedule but keeps an administrator pause (D38)', async () => {
  const now = Date.now();
  await f.run("UPDATE players SET team='DAL' WHERE id IN ('qb','rb','te')");
  const schedule = {
    season: 2026,
    retrievedAt: new Date(now).toISOString(),
    source: 'https://example.test/schedule',
    complete: true,
    games: [
      {
        id: 'sun',
        week: 1,
        homeTeam: 'DAL',
        awayTeam: 'NYG',
        kickoffAt: new Date(now + 3 * HOUR).toISOString(),
        status: 'SCHEDULED',
      },
    ],
  };
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  const status = async () =>
    (
      (await f.first("SELECT status FROM market_periods WHERE id='p-a'")) as {
        status: string;
      }
    ).status;
  expect(await status()).toBe('OPEN');

  // The schedule went stale, so the week paused.
  await f.run(
    "UPDATE market_periods SET status='PAUSED',schedule_expires_at=1 WHERE id='p-a'",
  );
  schedule.retrievedAt = new Date(now + 1).toISOString();
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  expect(await status()).toBe('OPEN');
  expect(
    await f.first(
      "SELECT actor_user_id,reason FROM audit_logs WHERE action='MARKET_STATE_CHANGED' AND json_extract(details_json,'$.to')='OPEN'",
    ),
  ).toEqual({
    actor_user_id: null,
    reason: 'Resumed automatically after a fresh schedule (D38)',
  });
  expect((await trade('rb', 'reopened')).quantity).toBe(1);

  // An administrator's pause stays until an administrator resumes.
  await f.run("UPDATE market_periods SET status='PAUSED' WHERE id='p-a'");
  await f.run(
    "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES('admin-pause','a','alice','MARKET_STATE_CHANGED','Checking a game',json_object('periodId','p-a','from','OPEN','to','PAUSED'))",
  );
  schedule.retrievedAt = new Date(now + 2).toISOString();
  await storeSchedule(f.db, schedule);
  await refreshMarketDeadline(f.db, 'a');
  expect(await status()).toBe('PAUSED');
});
