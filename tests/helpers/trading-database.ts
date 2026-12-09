import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { createMembership } from '../../src/worker/db/members';
import { freezeOpeningOwnership } from '../../src/worker/db/periods';
import { createSession } from '../../src/worker/auth/security';

export async function tradingDatabase(
  options: {
    priceCents?: number;
    playerIds?: string[];
    week?: number;
    formulaVersion?: string;
  } = {},
) {
  const price = options.priceCents ?? 7000;
  const players = options.playerIds ?? ['qb', 'rb'];
  const root = resolve('.wrangler/trading-tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'run-'));
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'trading-test',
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
  const close = async () => {
    await runtime.dispose();
    if (resolve(directory).startsWith(root + sep))
      await rm(directory, { recursive: true, force: true });
  };
  try {
    const db = (await runtime.getD1Database('DB')) as unknown as D1Database;
    for (const file of (await readdir('migrations'))
      .filter((file) => file.endsWith('.sql'))
      .sort())
      await db.batch(
        unstable_splitSqlQuery(
          await readFile(join('migrations', file), 'utf8'),
        ).map((sql) => db.prepare(sql)),
      );
    const run = (sql: string, ...args: (string | number | null)[]) =>
      db
        .prepare(sql)
        .bind(...args)
        .run();
    const first = (sql: string, ...args: (string | number | null)[]) =>
      db
        .prepare(sql)
        .bind(...args)
        .first<Record<string, unknown>>();
    await run(
      "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject) VALUES('alice','alice@example.test','Alice','alice_fpm','test','alice'),('bob','bob@example.test','Bob','bob_fpm','test','bob')",
    );
    for (const player of players)
      await run(
        "INSERT INTO players(id,external_player_id,display_name,position,status) VALUES(?,?,?,'QB','ACTIVE')",
        player,
        `test-${player}`,
        `Test ${player}`,
      );
    for (const competitionId of ['a', 'b']) {
      await run(
        'INSERT INTO competitions(id,name,season,starts_at,ends_at) VALUES(?,?,2026,1,?)',
        competitionId,
        `Test ${competitionId}`,
        Date.now() + 86400000,
      );
      await run(
        'INSERT INTO competition_settings(competition_id,version,formula_version) VALUES(?,1,?)',
        competitionId,
        options.formulaVersion ?? 'fpm-v1',
      );
      await run(
        "UPDATE competitions SET active_settings_version=1,status='ACTIVE' WHERE id=?",
        competitionId,
      );
      for (const player of players)
        await run(
          'INSERT INTO competition_players(competition_id,player_id) VALUES(?,?)',
          competitionId,
          player,
        );
      await run(
        "INSERT INTO price_versions(id,competition_id,kind,settings_version) VALUES(?,?,'INITIAL',1)",
        `v-${competitionId}`,
        competitionId,
      );
      for (const playerId of players)
        await run(
          `INSERT INTO market_prices(competition_id,price_version_id,player_id,performance_rating,performance_target_dollars,
          starting_shares_outstanding,unrestricted_price_dollars,lower_limit_cents,upper_limit_cents,final_price_cents)
          VALUES(?,?,?,20,70,0,70,500,20000,?)`,
          competitionId,
          `v-${competitionId}`,
          playerId,
          price,
        );
      await run(
        "UPDATE price_versions SET status='PUBLISHED',published_at=1 WHERE id=?",
        `v-${competitionId}`,
      );
      await run(
        'INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id) VALUES(?,?,1,2026,?,1,1,?,?)',
        `p-${competitionId}`,
        competitionId,
        options.week ?? 1,
        Date.now() + 3600000,
        `v-${competitionId}`,
      );
      await freezeOpeningOwnership(db, {
        competitionId,
        periodId: `p-${competitionId}`,
      });
      await run(
        "UPDATE market_periods SET status='OPEN' WHERE id=?",
        `p-${competitionId}`,
      );
      await run(
        'UPDATE competitions SET current_period_id=?,active_price_version_id=? WHERE id=?',
        `p-${competitionId}`,
        `v-${competitionId}`,
        competitionId,
      );
      await createMembership(db, { competitionId, userId: 'alice' });
    }
    await createMembership(db, { competitionId: 'b', userId: 'bob' });
    const session = await createSession(db, 'alice');
    return { db, run, first, session, close };
  } catch (error) {
    await close();
    throw error;
  }
}
