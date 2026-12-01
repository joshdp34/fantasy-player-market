import { z } from 'zod';

const identity = z.string().min(1).max(200);
const scopeSchema = z.object({ competitionId: identity, userId: identity });

export type MemberScope = z.infer<typeof scopeSchema>;
export type MemberRow = {
  id: string;
  competition_id: string;
  user_id: string;
  starting_cash_cents: number;
  cash_balance_cents: number;
  status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN';
};

export async function findMember(db: D1Database, scope: MemberScope) {
  const { competitionId, userId } = scopeSchema.parse(scope);
  return db
    .prepare(
      `SELECT id, competition_id, user_id, starting_cash_cents,
    cash_balance_cents, status FROM competition_members
    WHERE competition_id = ? AND user_id = ?`,
    )
    .bind(competitionId, userId)
    .first<MemberRow>();
}

/** Internal persistence primitive. The caller must authorize admission in step 6. */
export async function createMembership(db: D1Database, scope: MemberScope) {
  const { competitionId, userId } = scopeSchema.parse(scope);
  // A single INSERT ... SELECT serializes the existence check with creation and
  // reads the starting-cash quote (D18) in the same statement. Database triggers
  // check the quote, record its inputs and create the ledger credit atomically.
  await db
    .prepare(
      `INSERT INTO competition_members
    (id, competition_id, user_id, settings_version, starting_cash_cents)
    SELECT ?, q.competition_id, ?, q.settings_version, q.starting_cash_cents
    FROM starting_cash_quotes q
    WHERE q.competition_id = ? AND q.starting_cash_cents IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM competition_members WHERE competition_id = q.competition_id AND user_id = ?
    )`,
    )
    .bind(crypto.randomUUID(), userId, competitionId, userId)
    .run();
  const member = await findMember(db, { competitionId, userId });
  if (!member)
    throw new Error(
      'Competition, active settings or a priced starting-cash quote is unavailable.',
    );
  return member;
}

export async function listHoldings(db: D1Database, scope: MemberScope) {
  const { competitionId, userId } = scopeSchema.parse(scope);
  const result = await db
    .prepare(
      `SELECT h.player_id, h.quantity, h.total_cost_basis_cents
    FROM holdings h JOIN competition_members m
      ON m.competition_id = h.competition_id AND m.user_id = h.user_id
    WHERE h.competition_id = ? AND h.user_id = ? ORDER BY h.player_id`,
    )
    .bind(competitionId, userId)
    .all<{
      player_id: string;
      quantity: number;
      total_cost_basis_cents: number;
    }>();
  return result.results;
}

export async function reconcileMember(db: D1Database, scope: MemberScope) {
  const { competitionId, userId } = scopeSchema.parse(scope);
  const [cash, holdings] = await db.batch([
    db
      .prepare(
        `SELECT difference_cents FROM cash_reconciliation
      WHERE competition_id = ? AND user_id = ?`,
      )
      .bind(competitionId, userId),
    db
      .prepare(
        `SELECT player_id, quantity_difference, cost_basis_difference_cents
      FROM holdings_reconciliation WHERE competition_id = ? AND user_id = ?
      AND (quantity_difference <> 0 OR cost_basis_difference_cents <> 0)`,
      )
      .bind(competitionId, userId),
  ]);
  return {
    cash: cash?.results ?? [],
    holdingDifferences: holdings?.results ?? [],
  };
}
