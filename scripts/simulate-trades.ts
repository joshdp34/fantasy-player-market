/**
 * D31: rebalances the simulated users on the hosted production site, through
 * this computer's Wrangler sign-in. "Simulated trades.cmd" runs it.
 *
 *   node scripts/run-ts.mjs scripts/simulate-trades.ts
 *     [--dry-run]           show the plan without trading
 *     [--round 2]           an extra round in the same week
 *     [--competition <id>]  only this competition (by default, each active
 *                           competition with simulated users in turn)
 *     [--join]              with --competition: first add the simulated users
 *                           who are not members yet
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { parseConfig } from './config.mjs';
import { joinSimulatedUsers, runSimulation } from './simulation';

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const production = parseConfig(readFileSync('wrangler.jsonc', 'utf8')).env
    .production.d1_databases[0];
  // A separate configuration: only this script connects to hosted data.
  const directory = resolve('.wrangler/script-build');
  mkdirSync(directory, { recursive: true });
  const configPath = resolve(directory, 'simulation.jsonc');
  writeFileSync(
    configPath,
    JSON.stringify({
      name: 'fpm-simulation',
      compatibility_date: '2026-11-24',
      d1_databases: [
        {
          binding: 'DB',
          database_name: production.database_name,
          database_id: production.database_id,
          remote: true,
        },
      ],
    }),
  );
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath,
    persist: false,
    remoteBindings: true,
  });
  try {
    const db = proxy.env.DB;
    const chosen = option('competition');
    if (args.includes('--join')) {
      if (!chosen) throw new Error('--join needs --competition <id>.');
      if (args.includes('--dry-run'))
        throw new Error('--join adds members; run it without --dry-run.');
      const joined = await joinSimulatedUsers(db, chosen, (message) =>
        console.log(message),
      );
      console.log(`${joined} simulated users joined ${chosen}.\n`);
    }
    const { results } = await db
      .prepare(
        `SELECT c.id,c.name FROM competitions c WHERE c.status='ACTIVE' AND (c.id=? OR ? IS NULL) AND EXISTS(
        SELECT 1 FROM competition_members m JOIN users u ON u.id=m.user_id AND u.is_sim=1 WHERE m.competition_id=c.id)
        ORDER BY c.league,c.id`,
      )
      .bind(chosen ?? null, chosen ?? null)
      .all<{ id: string; name: string }>();
    if (!results.length)
      throw new Error(
        chosen
          ? `${chosen} is not active or has no simulated users.`
          : 'No active competition has simulated users.',
      );
    // A problem in one competition does not stop the others.
    let failed = 0;
    for (const competition of results) {
      if (results.length > 1) console.log(`\n== ${competition.name} ==`);
      try {
        await simulate(db, competition.id);
      } catch (error) {
        failed++;
        console.error(
          `ERROR: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (failed) process.exitCode = 1;
  } finally {
    await proxy.dispose();
  }
}

async function simulate(db: D1Database, competitionId: string) {
  const dryRun = args.includes('--dry-run');
  const result = await runSimulation(db, {
    competitionId,
    dryRun,
    ...(option('round') ? { round: option('round')! } : {}),
    log: (message) => console.log(message),
  });
  const noun = result.mode === 'TRADES' ? 'trades' : 'orders';
  console.log(
    `\n${dryRun ? 'Dry run, nothing changed. Planned' : 'Done.'} ${result.sales + result.purchases} ${noun}: ${result.sales} sales and ${result.purchases} purchases, ${result.shares} shares.`,
  );
  if (result.unchanged)
    console.log(`${result.unchanged} were already done earlier.`);
  if (result.skipped)
    console.log(`${result.skipped} were skipped because a rule blocked them.`);
  if (!dryRun && !(result.sales + result.purchases))
    console.log(
      `The simulated users have already made their week ${result.week} ${noun}.`,
    );
  if (!dryRun && result.mode === 'ORDERS')
    console.log(
      "They fill at the next week's opening prices, after you publish the settlement.",
    );
}

try {
  await main();
} catch (error) {
  console.error(
    `\nERROR: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
