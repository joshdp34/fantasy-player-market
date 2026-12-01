import { AuthError, secretToken } from '../auth/security';

const dbNow = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const leaseDuration = 60000;
export interface SettlementLease {
  competitionId: string;
  periodId: string;
  ownerToken: string;
  generation: number;
  expiresAt: number;
}

/** Acquiring an expired lease creates a new token and generation. A former owner
 * cannot renew or write with its old token after another worker takes over. */
export async function claimSettlementLease(
  db: D1Database,
  competitionId: string,
  periodId: string,
): Promise<SettlementLease> {
  const ownerToken = secretToken();
  const row = await db
    .prepare(
      `INSERT INTO settlement_leases(competition_id,market_period_id,owner_token,generation,expires_at)
    SELECT c.id,p.id,?,1,${dbNow}+? FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
    WHERE c.id=? AND p.id=? AND c.status='ACTIVE' AND p.status IN ('LOCKED','SETTLING')
    ON CONFLICT(competition_id,market_period_id) DO UPDATE SET owner_token=excluded.owner_token,
      generation=settlement_leases.generation+1,expires_at=excluded.expires_at
    WHERE settlement_leases.expires_at<=${dbNow}
    RETURNING generation,expires_at`,
    )
    .bind(ownerToken, leaseDuration, competitionId, periodId)
    .first<{ generation: number; expires_at: number }>();
  if (!row)
    throw new AuthError(
      409,
      'SETTLEMENT_BUSY',
      'Settlement requires the current locked period and an available processing lease.',
    );
  return {
    competitionId,
    periodId,
    ownerToken,
    generation: row.generation,
    expiresAt: row.expires_at,
  };
}
export async function renewSettlementLease(
  db: D1Database,
  lease: SettlementLease,
): Promise<SettlementLease> {
  const row = await db
    .prepare(
      `UPDATE settlement_leases SET expires_at=${dbNow}+?
    WHERE competition_id=? AND market_period_id=? AND owner_token=? AND generation=? AND expires_at>${dbNow}
    RETURNING expires_at`,
    )
    .bind(
      leaseDuration,
      lease.competitionId,
      lease.periodId,
      lease.ownerToken,
      lease.generation,
    )
    .first<{ expires_at: number }>();
  if (!row)
    throw new AuthError(
      409,
      'SETTLEMENT_LEASE_LOST',
      'Another worker may have taken over settlement. Reload its current progress.',
    );
  return { ...lease, expiresAt: row.expires_at };
}
export async function releaseSettlementLease(
  db: D1Database,
  lease: SettlementLease,
) {
  await db
    .prepare(
      'UPDATE settlement_leases SET expires_at=0 WHERE competition_id=? AND market_period_id=? AND owner_token=? AND generation=?',
    )
    .bind(
      lease.competitionId,
      lease.periodId,
      lease.ownerToken,
      lease.generation,
    )
    .run();
}

/** Wrap every staged write/checkpoint in the same D1 batch as this assertion.
 * Empty conditional updates cannot substitute for this failing constraint. */
export function leasedSettlementBatch(
  db: D1Database,
  lease: SettlementLease,
  statements: D1PreparedStatement[],
) {
  const guardId = crypto.randomUUID();
  return db.batch([
    db
      .prepare(
        `INSERT INTO settlement_write_guards(id,passed) VALUES(?,CASE WHEN EXISTS(
      SELECT 1 FROM settlement_leases l JOIN competitions c ON c.id=l.competition_id AND c.current_period_id=l.market_period_id
      JOIN market_periods p ON p.competition_id=l.competition_id AND p.id=l.market_period_id
      WHERE l.competition_id=? AND l.market_period_id=? AND l.owner_token=? AND l.generation=? AND l.expires_at>${dbNow}
      AND c.status='ACTIVE' AND p.status IN ('LOCKED','SETTLING')) THEN 1 ELSE 0 END)`,
      )
      .bind(
        guardId,
        lease.competitionId,
        lease.periodId,
        lease.ownerToken,
        lease.generation,
      ),
    ...statements,
    db.prepare('DELETE FROM settlement_write_guards WHERE id=?').bind(guardId),
  ]);
}
