import { afterEach, beforeEach, expect, it } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import { createSession, hash } from '../../src/worker/auth/security';
import { createMembership } from '../../src/worker/db/members';
import { tradingDatabase } from '../helpers/trading-database';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
let version = 1;
beforeEach(async () => {
  f = await tradingDatabase({ priceCents: 7000 });
  version = 1;
});
afterEach(async () => {
  await f?.close();
});

/** Activates a new immutable settings version for competition a. */
async function useSettings(
  fallbackCents: number,
  percentileBp: number,
  minimumPopulation: number,
) {
  version += 1;
  await f.run(
    `INSERT INTO competition_settings(competition_id,version,starting_cash_cents,starting_cash_percentile_bp,starting_cash_minimum_population)
    VALUES('a',?,?,?,?)`,
    version,
    fallbackCents,
    percentileBp,
    minimumPopulation,
  );
  await f.run(
    "UPDATE competitions SET active_settings_version=? WHERE id='a'",
    version,
  );
}
async function join(userId: string) {
  await f.run(
    "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject) VALUES(?,?,?,?,'test',?) ON CONFLICT DO NOTHING",
    userId,
    `${userId}@example.test`,
    userId,
    `${userId}_name`,
    userId,
  );
  return createMembership(f.db, { competitionId: 'a', userId });
}
async function buyOne(userId: string) {
  const session = await createSession(f.db, userId);
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  const response = await app.request(
    'http://localhost/api/competitions/a/trades/buy',
    {
      method: 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        Cookie: `__Host-fpm_session=${session.token}`,
        'X-CSRF-Token': await hash(`csrf:${session.token}`),
      },
      body: JSON.stringify({
        playerId: 'qb',
        priceVersionId: 'v-a',
        quantity: 1,
        idempotencyKey: crypto.randomUUID(),
      }),
    },
    env,
  );
  expect(await response.json()).toMatchObject({ allowed: true });
}
/** Four traders valued at $2,000, $4,000, $6,000 and $8,000, plus one non-trader. */
async function population() {
  for (const [userId, cents] of [
    ['u1', 200000],
    ['u2', 400000],
    ['u3', 600000],
    ['u4', 800000],
  ] as const) {
    await useSettings(cents, 2500, 99);
    expect((await join(userId)).starting_cash_cents).toBe(cents);
    await buyOne(userId);
  }
  await useSettings(100000, 2500, 99);
  await join('idle');
}
const record = (userId: string) =>
  f.first(
    "SELECT method,percentile_bp,minimum_population,population,price_version_id,starting_cash_cents FROM membership_funding_records WHERE competition_id='a' AND user_id=?",
    userId,
  );

it('uses the fallback below the minimum population of members who traded', async () => {
  expect((await join('bob')).starting_cash_cents).toBe(1000000);
  expect(await record('bob')).toEqual({
    method: 'FALLBACK',
    percentile_bp: 2500,
    minimum_population: 50,
    population: 0,
    price_version_id: 'v-a',
    starting_cash_cents: 1000000,
  });
  await population();
  await useSettings(1000000, 2500, 5);
  // Four traders; alice, bob and the idle member have never traded.
  expect((await join('late')).starting_cash_cents).toBe(1000000);
  expect(await record('late')).toMatchObject({
    method: 'FALLBACK',
    population: 4,
  });
});

it('credits the nearest-rank percentile of traded portfolios', async () => {
  await population();
  await useSettings(1000000, 2500, 4);
  expect((await join('p25')).starting_cash_cents).toBe(200000);
  expect(await record('p25')).toEqual({
    method: 'PERCENTILE',
    percentile_bp: 2500,
    minimum_population: 4,
    population: 4,
    price_version_id: 'v-a',
    starting_cash_cents: 200000,
  });
  await useSettings(1000000, 5000, 4);
  expect((await join('p50')).starting_cash_cents).toBe(400000);
  // ceil(0.75 * 4) = 3 and ceil(0.76 * 4) = 4.
  await useSettings(1000000, 7500, 4);
  expect((await join('p75')).starting_cash_cents).toBe(600000);
  await useSettings(1000000, 7600, 4);
  expect((await join('p76')).starting_cash_cents).toBe(800000);
  // Retrying returns the original membership without another credit.
  expect((await join('p25')).starting_cash_cents).toBe(200000);
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM cash_ledger WHERE competition_id='a' AND user_id='p25' AND entry_type='INITIAL_CREDIT'",
    ),
  ).toEqual({ n: 1 });
});

it('counts suspended members, excludes withdrawn members, and rejects other amounts', async () => {
  await population();
  await useSettings(1000000, 10000, 4);
  await f.run(
    "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='u4'",
  );
  expect((await join('top')).starting_cash_cents).toBe(800000);
  await f.run(
    "UPDATE competition_members SET status='WITHDRAWN' WHERE competition_id='a' AND user_id='u4'",
  );
  expect((await join('after')).starting_cash_cents).toBe(1000000);
  await f.run(
    "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject) VALUES('forged','forged@example.test','Forged','forged','test','forged')",
  );
  await expect(
    f.run(
      "INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents) VALUES('forged','a','forged',?,5000000)",
      version,
    ),
  ).rejects.toThrow(/current quote/);
  await expect(
    f.run(
      "UPDATE membership_funding_records SET starting_cash_cents=1 WHERE user_id='top'",
    ),
  ).rejects.toThrow(/immutable/);
});
