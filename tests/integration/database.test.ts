import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import {
  createMembership,
  findMember,
  listHoldings,
  reconcileMember,
} from '../../src/worker/db/members';
import { freezeOpeningOwnership } from '../../src/worker/db/periods';

let runtime: Miniflare | undefined;
let db: D1Database;
let directory: string;
const testRoot = resolve('.wrangler/db-tests');
const scopeA = { competitionId: 'a', userId: 'alice' };

async function run(sql: string, ...values: (string | number | null)[]) {
  return db
    .prepare(sql)
    .bind(...values)
    .run();
}
async function first<T = Record<string, unknown>>(
  sql: string,
  ...values: (string | number | null)[]
) {
  return db
    .prepare(sql)
    .bind(...values)
    .first<T>();
}

beforeEach(async () => {
  await mkdir(testRoot, { recursive: true });
  directory = await mkdtemp(join(testRoot, 'run-'));
  runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'schema-test',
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
  const files = (await readdir('migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = await readFile(join('migrations', file), 'utf8');
    await db.batch(
      unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)),
    );
  }
  await db.batch([
    db.prepare(`INSERT INTO users (id, email, display_name, username, oauth_provider, oauth_subject)
      VALUES ('alice', 'alice@example.test', 'Alice', 'alice_fpm', 'test', 'alice'), ('bob', 'bob@example.test', 'Bob', 'bob_fpm', 'test', 'bob')`),
    db.prepare(`INSERT INTO competitions (id, name, season, starts_at, ends_at)
      VALUES ('a', 'Test A', 2026, 1, 10000), ('b', 'Test B', 2026, 1, 10000)`),
    db.prepare(
      `INSERT INTO competition_settings (competition_id, version) VALUES ('a', 1), ('b', 1)`,
    ),
    db.prepare(`UPDATE competitions SET active_settings_version = 1`),
    db.prepare(`INSERT INTO players (id, external_player_id, display_name, position)
      VALUES ('shared', 'test-shared', 'Shared test player', 'QB'), ('only-b', 'test-only-b', 'B test player', 'RB')`),
    db.prepare(`INSERT INTO competition_players (competition_id, player_id)
      VALUES ('a', 'shared'), ('b', 'shared'), ('b', 'only-b')`),
    db.prepare(`INSERT INTO market_periods (id, competition_id, period_number, season, week, settings_version, opens_at, closes_at)
      VALUES ('pa', 'a', 1, 2026, 1, 1, 1, 100), ('pb', 'b', 1, 2026, 1, 1, 1, 100)`),
  ]);
});

afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
  // Delete only the disposable directory created by this test, never dev D1 state.
  if (directory && resolve(directory).startsWith(testRoot + sep)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function publishInitial(competitionId = 'a', playerId = 'shared') {
  const version = `v-${competitionId}`;
  await run(
    `INSERT INTO price_versions (id, competition_id, kind, settings_version) VALUES (?, ?, 'INITIAL', 1)`,
    version,
    competitionId,
  );
  await run(
    `INSERT INTO market_prices (competition_id, price_version_id, player_id, performance_rating,
    performance_target_dollars, starting_shares_outstanding, unrestricted_price_dollars, lower_limit_cents, upper_limit_cents, final_price_cents)
    VALUES (?, ?, ?, 20, 70, 0, 70, 500, 20000, 7000)`,
    competitionId,
    version,
    playerId,
  );
  await run(
    `UPDATE price_versions SET status = 'PUBLISHED', published_at = 10 WHERE id = ?`,
    version,
  );
  await run(
    `UPDATE market_periods SET opening_price_version_id = ? WHERE competition_id = ?`,
    version,
    competitionId,
  );
  return version;
}

function tradeStatement(
  id: string,
  quantity = 1,
  user = 'alice',
  competition = 'a',
  requestKey = id,
) {
  return db
    .prepare(
      `INSERT INTO trades (id, competition_id, market_period_id, user_id, player_id,
    price_version_id, trade_type, quantity, price_per_share_cents, total_amount_cents,
    cost_basis_delta_cents, idempotency_key, request_fingerprint, response_json)
    VALUES (?, ?, ?, ?, 'shared', ?, 'BUY', ?, 7000, ?, ?, ?, ?, '{"accepted":true}')`,
    )
    .bind(
      id,
      competition,
      `p${competition}`,
      user,
      `v-${competition}`,
      quantity,
      quantity * 7000,
      quantity * 7000,
      requestKey,
      'f'.repeat(64),
    );
}

describe('D1 migrations and persistence', () => {
  it('creates the full schema on a fresh D1 database with valid foreign keys', async () => {
    const tables = await db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all<{ name: string }>();
    expect(tables.results.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        'users',
        'sessions',
        'competitions',
        'competition_settings',
        'competition_members',
        'players',
        'competition_players',
        'games',
        'player_game_stats',
        'market_periods',
        'market_prices',
        'holdings',
        'trades',
        'cash_ledger',
        'portfolio_snapshots',
        'settlement_runs',
        'data_imports',
        'audit_logs',
        'price_versions',
        'settlement_observations',
        'period_opening_ownership',
        'job_checkpoints',
      ]),
    );
    expect(
      (await db.prepare('PRAGMA foreign_key_check').all()).results,
    ).toEqual([]);
  });

  it('funds concurrent duplicate joins exactly once', async () => {
    const members = await Promise.all(
      Array.from({ length: 8 }, () => createMembership(db, scopeA)),
    );
    expect(new Set(members.map((member) => member.id)).size).toBe(1);
    expect(members[0]?.cash_balance_cents).toBe(1_000_000);
    expect(
      await first(
        `SELECT COUNT(*) AS n, SUM(amount_cents) AS total FROM cash_ledger`,
      ),
    ).toEqual({ n: 1, total: 1_000_000 });
    expect(await reconcileMember(db, scopeA)).toEqual({
      cash: [{ difference_cents: 0 }],
      holdingDifferences: [],
    });
  });

  it('rejects duplicate funding, changed starting cash and cash outside the ledger', async () => {
    const member = await createMembership(db, scopeA);
    await expect(
      run(`INSERT INTO cash_ledger (id, competition_id, user_id, entry_type, amount_cents)
      VALUES ('extra', 'a', 'alice', 'INITIAL_CREDIT', 1000000)`),
    ).rejects.toThrow();
    await expect(
      run(
        `UPDATE competition_members SET starting_cash_cents = 2000000 WHERE id = ?`,
        member.id,
      ),
    ).rejects.toThrow();
    await expect(
      run(
        `UPDATE competition_members SET cash_balance_cents = -1 WHERE id = ?`,
        member.id,
      ),
    ).rejects.toThrow();
    await expect(
      run(
        `UPDATE competition_members SET cash_balance_cents = 2000000 WHERE id = ?`,
        member.id,
      ),
    ).rejects.toThrow();
    expect((await findMember(db, scopeA))?.cash_balance_cents).toBe(1_000_000);
  });

  it('rejects invalid numeric holdings and unauthorized competition references', async () => {
    await createMembership(db, scopeA);
    for (const [quantity, basis] of [
      [-1, 0],
      [1.5, 0],
      [1, -1],
      [1, 1.5],
      [0, 100],
    ]) {
      await expect(
        run(
          `INSERT INTO holdings VALUES ('a', 'alice', 'shared', ?, ?, 1)`,
          quantity!,
          basis!,
        ),
      ).rejects.toThrow();
    }
    await expect(
      run(`INSERT INTO holdings VALUES ('a', 'bob', 'shared', 1, 7000, 1)`),
    ).rejects.toThrow();
    await expect(
      run(`INSERT INTO holdings VALUES ('a', 'alice', 'only-b', 1, 7000, 1)`),
    ).rejects.toThrow();
    await expect(
      run(
        `INSERT INTO period_opening_ownership VALUES ('a', 'pb', 'shared', 0, 1)`,
      ),
    ).rejects.toThrow();
  });

  it('scopes reads and detects projection discrepancies without leaking another competition', async () => {
    await createMembership(db, scopeA);
    await createMembership(db, { competitionId: 'b', userId: 'alice' });
    await createMembership(db, { competitionId: 'b', userId: 'bob' });
    await run(
      `INSERT INTO holdings VALUES ('b', 'alice', 'shared', 2, 14000, 1), ('b', 'bob', 'only-b', 1, 5000, 1)`,
    );
    expect(await listHoldings(db, scopeA)).toEqual([]);
    expect(
      await findMember(db, { competitionId: 'a', userId: 'bob' }),
    ).toBeNull();
    expect(
      await listHoldings(db, { competitionId: 'b', userId: 'alice' }),
    ).toEqual([
      { player_id: 'shared', quantity: 2, total_cost_basis_cents: 14000 },
    ]);
    expect((await reconcileMember(db, scopeA)).holdingDifferences).toEqual([]);
    expect(
      (await reconcileMember(db, { competitionId: 'b', userId: 'alice' }))
        .holdingDifferences,
    ).toHaveLength(1);
  });

  it('keeps settings snapshots immutable, including INSERT OR REPLACE', async () => {
    await expect(
      run(
        `UPDATE competition_settings SET starting_cash_cents = 2000000 WHERE competition_id = 'a'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM competition_settings WHERE competition_id = 'a'`),
    ).rejects.toThrow();
    await expect(
      run(
        `INSERT OR REPLACE INTO competition_settings (competition_id, version) VALUES ('a', 1)`,
      ),
    ).rejects.toThrow();
    await run(
      `INSERT INTO competition_settings (competition_id, version, starting_cash_cents) VALUES ('a', 2, 2000000)`,
    );
    await run(
      `UPDATE competitions SET active_settings_version = 2 WHERE id = 'a'`,
    );
    expect((await createMembership(db, scopeA)).starting_cash_cents).toBe(
      2_000_000,
    );
  });

  it('captures initial zero ownership once and freezes later ownership by competition', async () => {
    const initial = await freezeOpeningOwnership(db, {
      competitionId: 'a',
      periodId: 'pa',
    });
    expect(initial).toEqual([{ player_id: 'shared', quantity: 0 }]);
    await createMembership(db, scopeA);
    await run(
      `INSERT INTO holdings VALUES ('a', 'alice', 'shared', 2, 14000, 1)`,
    );
    expect(
      await freezeOpeningOwnership(db, { competitionId: 'a', periodId: 'pa' }),
    ).toEqual(initial);
    await run(`INSERT INTO market_periods (id, competition_id, period_number, season, week, settings_version, opens_at, closes_at)
      VALUES ('pa2', 'a', 2, 2026, 2, 1, 100, 200)`);
    expect(
      await freezeOpeningOwnership(db, { competitionId: 'a', periodId: 'pa2' }),
    ).toEqual([{ player_id: 'shared', quantity: 2 }]);
    await expect(
      run(
        `UPDATE period_opening_ownership SET quantity = 9 WHERE competition_id = 'a'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(
        `UPDATE market_periods SET opening_snapshot_sealed_at = NULL WHERE id = 'pa'`,
      ),
    ).rejects.toThrow();
    await expect(
      freezeOpeningOwnership(db, { competitionId: 'a', periodId: 'pb' }),
    ).rejects.toThrow();
  });

  it('rejects publication pointers to another competition or to staged prices', async () => {
    await run(
      `INSERT INTO price_versions (id, competition_id, kind, settings_version) VALUES ('staged', 'a', 'INITIAL', 1)`,
    );
    await expect(
      run(
        `UPDATE competitions SET active_price_version_id = 'staged' WHERE id = 'a'`,
      ),
    ).rejects.toThrow();
    await publishInitial('b');
    await expect(
      run(
        `UPDATE competitions SET active_price_version_id = 'v-b' WHERE id = 'a'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE competitions SET current_period_id = 'pb' WHERE id = 'a'`),
    ).rejects.toThrow();
  });

  it('makes published prices and snapshots immutable and rejects late child rows', async () => {
    await createMembership(db, scopeA);
    await publishInitial();
    await expect(
      run(
        `UPDATE market_prices SET final_price_cents = 8000 WHERE competition_id = 'a'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM market_prices WHERE competition_id = 'a'`),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE price_versions SET status = 'STAGED' WHERE id = 'v-a'`),
    ).rejects.toThrow();
    await expect(
      run(
        `INSERT INTO portfolio_snapshots VALUES ('a', 'v-a', 'alice', 1000000, 0, 1000000, 0, 1, 1)`,
      ),
    ).rejects.toThrow();
    await run(
      `INSERT INTO price_versions (id, competition_id, kind, settings_version) VALUES ('other', 'a', 'INITIAL', 1)`,
    );
    await expect(
      run(
        `UPDATE price_versions SET status = 'PUBLISHED', published_at = 20 WHERE id = 'other'`,
      ),
    ).rejects.toThrow();
  });

  it('enforces immutable trade history, cent prices and scoped idempotency', async () => {
    await createMembership(db, scopeA);
    await createMembership(db, { competitionId: 'b', userId: 'alice' });
    await publishInitial();
    await publishInitial('b');
    await tradeStatement('request-1').run();
    await expect(tradeStatement('request-1').run()).rejects.toThrow();
    await expect(
      tradeStatement('other-id', 1, 'alice', 'a', 'request-1').run(),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE trades SET quantity = 2 WHERE id = 'request-1'`),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM trades WHERE id = 'request-1'`),
    ).rejects.toThrow();
    await expect(tradeStatement('bad-quantity', 0).run()).rejects.toThrow();
    await expect(tradeStatement('fraction', 1.5).run()).rejects.toThrow();
    await expect(
      run(
        `INSERT OR REPLACE INTO trades SELECT * FROM trades WHERE id = 'request-1'`,
      ),
    ).rejects.toThrow();
    await tradeStatement('b-trade', 1, 'alice', 'b', 'request-1').run();
    await createMembership(db, { competitionId: 'a', userId: 'bob' });
    await tradeStatement('bob-trade', 1, 'bob', 'a', 'request-1').run();
    // The same request key can be used in a different competition.
    expect(
      await first(`SELECT COUNT(*) AS n FROM trades WHERE user_id = 'alice'`),
    ).toEqual({ n: 2 });
    expect(
      await first(`SELECT request_fingerprint, response_json FROM trades
      WHERE competition_id = 'a' AND user_id = 'alice' AND idempotency_key = 'request-1'`),
    ).toEqual({
      request_fingerprint: 'f'.repeat(64),
      response_json: '{"accepted":true}',
    });
    await expect(
      run(
        `INSERT INTO cash_ledger VALUES ('bad', 'a', 'alice', 'TRADE', 'b-trade', -7000, 1)`,
      ),
    ).rejects.toThrow();
  });

  it('rolls back the whole D1 batch when a trade would make cash negative', async () => {
    await createMembership(db, scopeA);
    await publishInitial();
    await expect(
      db.batch([
        tradeStatement('overspend', 200),
        db.prepare(
          `INSERT INTO cash_ledger VALUES ('debit', 'a', 'alice', 'TRADE', 'overspend', -1400000, 1)`,
        ),
        db.prepare(
          `INSERT INTO holdings VALUES ('a', 'alice', 'shared', 200, 1400000, 1)`,
        ),
      ]),
    ).rejects.toThrow();
    expect((await findMember(db, scopeA))?.cash_balance_cents).toBe(1_000_000);
    expect(await first(`SELECT COUNT(*) AS n FROM trades`)).toEqual({ n: 0 });
    expect(await first(`SELECT COUNT(*) AS n FROM cash_ledger`)).toEqual({
      n: 1,
    });
  });

  it('reconciles a valid atomic trade and rolls back if a later holdings write fails', async () => {
    await createMembership(db, scopeA);
    await publishInitial();
    await db.batch([
      tradeStatement('buy'),
      db.prepare(
        `INSERT INTO cash_ledger VALUES ('debit', 'a', 'alice', 'TRADE', 'buy', -7000, 1)`,
      ),
      db.prepare(
        `INSERT INTO holdings VALUES ('a', 'alice', 'shared', 1, 7000, 1)`,
      ),
    ]);
    expect((await findMember(db, scopeA))?.cash_balance_cents).toBe(993_000);
    expect(await reconcileMember(db, scopeA)).toEqual({
      cash: [{ difference_cents: 0 }],
      holdingDifferences: [],
    });
    await expect(
      db.batch([
        tradeStatement('failure'),
        db.prepare(
          `INSERT INTO cash_ledger VALUES ('debit2', 'a', 'alice', 'TRADE', 'failure', -7000, 1)`,
        ),
        db.prepare(
          `UPDATE holdings SET quantity = -1 WHERE competition_id = 'a' AND user_id = 'alice'`,
        ),
      ]),
    ).rejects.toThrow();
    expect((await findMember(db, scopeA))?.cash_balance_cents).toBe(993_000);
    expect(await first(`SELECT COUNT(*) AS n FROM trades`)).toEqual({ n: 1 });
  });

  it('preserves corrected statistics as separate revisions and retains frozen inputs', async () => {
    await run(`INSERT INTO games (id, external_game_id, season, season_type, week, home_team, away_team)
      VALUES ('game', 'test-game', 2026, 'REG', 1, 'A', 'B')`);
    for (const [id, yards] of [
      ['first', 200],
      ['corrected', 201],
    ] as const) {
      await run(
        `INSERT INTO data_imports (id, provider, source_checksum, schema_version, manifest_json, retrieved_at)
        VALUES (?, 'test', ?, 'v1', '{}', 1)`,
        id,
        id,
      );
      await run(
        `INSERT INTO player_game_stats (id, import_id, player_id, game_id, participation_status, participation_evidence_json, passing_yards)
        VALUES (?, ?, 'shared', 'game', 'PLAYED', '{"source":"test"}', ?)`,
        id,
        id,
        yards,
      );
      await run(
        `UPDATE data_imports SET status = 'COMPLETE', completed_at = 2 WHERE id = ?`,
        id,
      );
    }
    await expect(
      run(`UPDATE player_game_stats SET passing_yards = 99 WHERE id = 'first'`),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE data_imports SET status = 'STAGING' WHERE id = 'first'`),
    ).rejects.toThrow();
    await run(
      `INSERT INTO price_versions (id, competition_id, kind, settings_version) VALUES ('preview', 'a', 'INITIAL', 1)`,
    );
    await run(`INSERT INTO market_prices (competition_id, price_version_id, player_id, performance_rating,
      performance_target_dollars, starting_shares_outstanding, unrestricted_price_dollars, lower_limit_cents, upper_limit_cents, final_price_cents)
      VALUES ('a', 'preview', 'shared', 8, 34, 0, 34, 500, 20000, 3400)`);
    await run(
      `INSERT INTO settlement_observations VALUES ('a', 'preview', 'shared', 1, 'first', 8, 1)`,
    );
    expect(
      await first(
        `SELECT s.passing_yards FROM settlement_observations o JOIN player_game_stats s ON s.id = o.stats_revision_id`,
      ),
    ).toEqual({ passing_yards: 200 });
    await expect(
      run(`INSERT INTO player_game_stats (id, import_id, player_id, game_id, participation_status)
      VALUES ('late', 'first', 'shared', 'game', 'UNKNOWN')`),
    ).rejects.toThrow();
  });

  it('allows only one published settlement per period and rejects cross-competition runs', async () => {
    for (const id of ['run1', 'run2']) {
      await run(
        `INSERT INTO settlement_runs (id, competition_id, market_period_id, settings_version, input_fingerprint)
        VALUES (?, 'a', 'pa', 1, ?)`,
        id,
        id,
      );
    }
    await run(
      `UPDATE settlement_runs SET status = 'PUBLISHED', published_at = 10 WHERE id = 'run1'`,
    );
    await expect(
      run(
        `UPDATE settlement_runs SET status = 'PUBLISHED', published_at = 11 WHERE id = 'run2'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE settlement_runs SET status = 'READY' WHERE id = 'run1'`),
    ).rejects.toThrow();
    await expect(
      run(`INSERT INTO price_versions (id, competition_id, kind, market_period_id, settlement_run_id, settings_version)
      VALUES ('wrong', 'b', 'SETTLEMENT', 'pb', 'run1', 1)`),
    ).rejects.toThrow();
  });

  it('requires market setup and does not reopen completed competitions', async () => {
    await expect(
      run(`UPDATE market_periods SET status = 'OPEN' WHERE id = 'pa'`),
    ).rejects.toThrow();
    await publishInitial();
    await freezeOpeningOwnership(db, { competitionId: 'a', periodId: 'pa' });
    await run(`UPDATE competitions SET status = 'ACTIVE' WHERE id = 'a'`);
    await run(`UPDATE market_periods SET status = 'OPEN' WHERE id = 'pa'`);
    await expect(
      run(`UPDATE competitions SET status = 'COMPLETED' WHERE id = 'a'`),
    ).rejects.toThrow();
    await run(`UPDATE market_periods SET status = 'LOCKED' WHERE id = 'pa'`);
    await run(`UPDATE market_periods SET status = 'SETTLING' WHERE id = 'pa'`);
    await run(`UPDATE market_periods SET status = 'COMPLETED' WHERE id = 'pa'`);
    await expect(
      run(`UPDATE market_periods SET status = 'OPEN' WHERE id = 'pa'`),
    ).rejects.toThrow();
    await run(`UPDATE competitions SET status = 'COMPLETED' WHERE id = 'a'`);
    await expect(
      run(`UPDATE market_periods SET status = 'OPEN' WHERE id = 'pa'`),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE competitions SET status = 'ACTIVE' WHERE id = 'a'`),
    ).rejects.toThrow();
  });
});
