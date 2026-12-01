import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import {
  readTradingState,
  readTradeReceipt,
  tradeStatements,
} from '../../src/worker/trading/repository';
import { reconcileMember } from '../../src/worker/db/members';

let fixture: Awaited<ReturnType<typeof tradingDatabase>>;
const scope = { competitionId: 'a', userId: 'alice' };
beforeEach(async () => {
  fixture = await tradingDatabase();
});
afterEach(async () => {
  await fixture?.close();
});

async function prepared(playerId = 'qb') {
  const snapshot = await readTradingState(fixture.db, scope, playerId);
  expect(snapshot?.state.holdings).toEqual([]);
  const id = crypto.randomUUID();
  return {
    id,
    snapshot: snapshot!,
    statements: tradeStatements(
      fixture.db,
      scope,
      {
        side: 'BUY',
        playerId,
        priceVersionId: 'v-a',
        quantity: 1,
        idempotencyKey: id,
      },
      fixture.session.tokenHash,
      snapshot!.serialized,
      'f'.repeat(64),
      {
        id,
        periodId: 'p-a',
        priceCents: 7000,
        amountCents: 7000,
        basisDeltaCents: 7000,
        resultingQuantity: 1,
        resultingBasisCents: 7000,
        response: { tradeId: id, cashCents: 993000 },
      },
    ),
  };
}
async function untouched() {
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 0,
  });
  expect(await fixture.first('SELECT COUNT(*) AS n FROM holdings')).toEqual({
    n: 0,
  });
  expect(
    await fixture.first('SELECT COUNT(*) AS n FROM trade_execution_guards'),
  ).toEqual({ n: 0 });
  expect(
    await fixture.first(
      "SELECT cash_balance_cents FROM competition_members WHERE competition_id='a' AND user_id='alice'",
    ),
  ).toEqual({ cash_balance_cents: 1000000 });
}

it('commits trade, holdings, ledger and original response together', async () => {
  const trade = await prepared();
  await fixture.db.batch(trade.statements);
  const receipt = await readTradeReceipt(fixture.db, scope, trade.id);
  expect(JSON.parse(receipt!.response_json)).toEqual({
    tradeId: trade.id,
    cashCents: 993000,
    executedAt: expect.any(Number),
  });
  expect(
    await fixture.first('SELECT COUNT(*) AS n FROM trade_execution_guards'),
  ).toEqual({ n: 0 });
  expect(await reconcileMember(fixture.db, scope)).toEqual({
    cash: [{ difference_cents: 0 }],
    holdingDifferences: [],
  });
});

it('allows only one concurrent mutation of a shared snapshot', async () => {
  const trades = await Promise.all([prepared(), prepared('rb')]);
  const results = await Promise.allSettled(
    trades.map((trade) => fixture.db.batch(trade.statements)),
  );
  expect(
    results.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  expect(await fixture.first('SELECT COUNT(*) AS n FROM trades')).toEqual({
    n: 1,
  });
  expect(
    await fixture.first(
      "SELECT COUNT(*) AS n FROM cash_ledger WHERE entry_type='TRADE'",
    ),
  ).toEqual({ n: 1 });
  expect(await reconcileMember(fixture.db, scope)).toEqual({
    cash: [{ difference_cents: 0 }],
    holdingDifferences: [],
  });
});

it.each([
  "UPDATE competition_members SET status='SUSPENDED' WHERE competition_id='a' AND user_id='alice'",
  "UPDATE market_periods SET status='PAUSED' WHERE id='p-a'",
  "UPDATE competition_players SET is_tradeable=0 WHERE competition_id='a' AND player_id='qb'",
  "UPDATE competition_players SET buy_enabled=0 WHERE competition_id='a' AND player_id='qb'",
  "UPDATE competitions SET active_price_version_id=NULL WHERE id='a'",
  "UPDATE players SET status='RELEASED' WHERE id='qb'",
  'UPDATE sessions SET revoked_at=1',
])('aborts a batch after a relevant state change: %s', async (sql) => {
  const trade = await prepared();
  await fixture.run(sql);
  await expect(fixture.db.batch(trade.statements)).rejects.toThrow(
    'trade_snapshot_current',
  );
  await untouched();
});

it('uses database execution time when the deadline passes after the snapshot read', async () => {
  await fixture.run(
    "UPDATE market_periods SET closes_at=CAST(unixepoch('subsec')*1000 AS INTEGER)+200 WHERE id='p-a'",
  );
  const trade = await prepared();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await expect(fixture.db.batch(trade.statements)).rejects.toThrow(
    'trade_snapshot_current',
  );
  await untouched();
});

it('rolls back prior writes when the final ledger insert fails', async () => {
  const trade = await prepared();
  await fixture.run(
    "CREATE TRIGGER test_ledger_failure BEFORE INSERT ON cash_ledger WHEN NEW.entry_type='TRADE' BEGIN SELECT RAISE(ABORT,'injected ledger failure'); END",
  );
  await expect(fixture.db.batch(trade.statements)).rejects.toThrow(
    'injected ledger failure',
  );
  await untouched();
});

it('returns only scoped state and receipts', async () => {
  const trade = await prepared();
  await fixture.db.batch(trade.statements);
  expect(
    await readTradingState(
      fixture.db,
      { competitionId: 'a', userId: 'bob' },
      'qb',
    ),
  ).toBeNull();
  expect(
    await readTradeReceipt(
      fixture.db,
      { competitionId: 'b', userId: 'alice' },
      trade.id,
    ),
  ).toBeNull();
  expect(
    await readTradeReceipt(
      fixture.db,
      { competitionId: 'a', userId: 'bob' },
      trade.id,
    ),
  ).toBeNull();
});
