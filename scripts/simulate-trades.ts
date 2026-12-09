/**
 * D31: rebalances the simulated users on the hosted production site, through
 * this computer's Wrangler sign-in. "Simulated trades.cmd" runs it.
 *
 *   node scripts/run-ts.mjs scripts/simulate-trades.ts
 *     [--dry-run]           show the plan without trading
 *     [--round 2]           an extra round in the same week
 *     [--competition <id>]  needed only with several active competitions
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { parseConfig } from './config.mjs';
import { runSimulation } from './simulation';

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
    let competitionId = option('competition');
    if (!competitionId) {
      const { results } = await db
        .prepare(
          `SELECT c.id FROM competitions c WHERE c.status='ACTIVE' AND EXISTS(
          SELECT 1 FROM competition_members m JOIN users u ON u.id=m.user_id AND u.is_sim=1 WHERE m.competition_id=c.id)`,
        )
        .all<{ id: string }>();
      if (results.length !== 1)
        throw new Error(
          `Found ${results.length} active competitions with simulated users. Pass --competition <id>.`,
        );
      competitionId = results[0]!.id;
    }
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
      console.log(
        `${result.skipped} were skipped because a rule blocked them.`,
      );
    if (!dryRun && !(result.sales + result.purchases))
      console.log(
        `The simulated users have already made their week ${result.week} ${noun}.`,
      );
    if (!dryRun && result.mode === 'ORDERS')
      console.log(
        "They fill at the next week's opening prices, after you publish the settlement.",
      );
  } finally {
    await proxy.dispose();
  }
}

try {
  await main();
} catch (error) {
  console.error(
    `\nERROR: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
