import { z } from 'zod';

const periodScopeSchema = z.object({
  competitionId: z.string().min(1).max(200),
  periodId: z.string().min(1).max(200),
});

/** Internal step-8 building block. Never callable directly from an unauthenticated route. */
export async function freezeOpeningOwnership(
  db: D1Database,
  scope: z.infer<typeof periodScopeSchema>,
) {
  const { competitionId, periodId } = periodScopeSchema.parse(scope);
  await db.batch([
    db
      .prepare(
        `INSERT INTO period_opening_ownership
      (competition_id, market_period_id, player_id, quantity)
      SELECT p.competition_id, p.id, cp.player_id, COALESCE(SUM(h.quantity), 0)
      FROM market_periods p JOIN competition_players cp ON cp.competition_id = p.competition_id
      LEFT JOIN holdings h ON h.competition_id = cp.competition_id AND h.player_id = cp.player_id
      WHERE p.competition_id = ? AND p.id = ? AND p.status = 'DRAFT'
        AND p.opening_snapshot_sealed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM period_opening_ownership o
          WHERE o.competition_id = p.competition_id AND o.market_period_id = p.id AND o.player_id = cp.player_id)
      GROUP BY p.competition_id, p.id, cp.player_id`,
      )
      .bind(competitionId, periodId),
    db
      .prepare(
        `UPDATE market_periods SET opening_snapshot_sealed_at = ?
      WHERE competition_id = ? AND id = ? AND status = 'DRAFT'
      AND opening_snapshot_sealed_at IS NULL`,
      )
      .bind(Date.now(), competitionId, periodId),
  ]);
  const period = await db
    .prepare(
      `SELECT opening_snapshot_sealed_at FROM market_periods
    WHERE competition_id = ? AND id = ?`,
    )
    .bind(competitionId, periodId)
    .first<{ opening_snapshot_sealed_at: number | null }>();
  if (!period?.opening_snapshot_sealed_at)
    throw new Error('A draft period is required to freeze opening ownership.');
  const result = await db
    .prepare(
      `SELECT player_id, quantity FROM period_opening_ownership
    WHERE competition_id = ? AND market_period_id = ? ORDER BY player_id`,
    )
    .bind(competitionId, periodId)
    .all<{ player_id: string; quantity: number }>();
  return result.results;
}
