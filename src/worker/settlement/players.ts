import { AuthError } from '../auth/security';
import { asLeague, positionsFor } from './league';

/**
 * D21: requests a player's addition to an initialized market. The player joins
 * the pool now and has no price, so no one can trade them. The next published
 * weekly settlement prices them at their position's median, and they trade
 * from the period that settlement opens.
 */
export async function addMarketPlayer(
  db: D1Database,
  competitionId: string,
  playerId: string,
  actor: string,
  reason: string,
) {
  const row = await db
    .prepare(
      `SELECT c.status,c.league,(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized,
      a.id AS player_id,a.position,a.league AS player_league,a.status AS player_status,
      pa.entry_period_id,(SELECT 1 FROM competition_players cp WHERE cp.competition_id=c.id AND cp.player_id=a.id) AS in_pool
      FROM competitions c LEFT JOIN players a ON a.id=? LEFT JOIN player_additions pa ON pa.competition_id=c.id AND pa.player_id=a.id WHERE c.id=?`,
    )
    .bind(playerId, competitionId)
    .first<{
      status: string;
      league: string;
      initialized: number | null;
      player_id: string | null;
      position: string | null;
      player_league: string | null;
      player_status: string | null;
      entry_period_id: string | null;
      in_pool: number | null;
    }>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  if (row.in_pool)
    return {
      playerId,
      status: row.entry_period_id ? 'ENTERED' : 'PENDING',
    };
  if (row.status !== 'ACTIVE' || !row.initialized)
    throw new AuthError(
      409,
      'MARKET_NOT_INITIALIZED',
      'Players can be added only to an active, initialized market.',
    );
  if (!row.player_id)
    throw new AuthError(
      404,
      'PLAYER_NOT_FOUND',
      'Import the player before adding them to the market.',
    );
  if (
    row.player_league !== row.league ||
    !positionsFor(asLeague(row.league)).includes(row.position!) ||
    row.player_status === 'RELEASED'
  )
    throw new AuthError(
      409,
      'PLAYER_INELIGIBLE',
      `The player must be an unreleased ${positionsFor(asLeague(row.league)).join(', ')} in this league.`,
    );
  const guard = crypto.randomUUID(),
    now = Date.now();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')
        AND EXISTS(SELECT 1 FROM competitions c JOIN market_initializations i ON i.competition_id=c.id WHERE c.id=? AND c.status='ACTIVE')
        AND EXISTS(SELECT 1 FROM players WHERE id=? AND position=? AND status<>'RELEASED') THEN 1 ELSE 0 END)`,
        )
        .bind(guard, actor, competitionId, playerId, row.position),
      db
        .prepare(
          'INSERT INTO competition_players(competition_id,player_id,added_at) VALUES(?,?,?)',
        )
        .bind(competitionId, playerId, now),
      db
        .prepare(
          'INSERT INTO player_additions(competition_id,player_id,position,requested_at,requested_by,reason) VALUES(?,?,?,?,?,?)',
        )
        .bind(competitionId, playerId, row.position, now, actor, reason),
      db
        .prepare(
          "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'PLAYER_ADDITION_REQUESTED',?,?)",
        )
        .bind(
          `player-addition:${competitionId}:${playerId}`,
          competitionId,
          actor,
          reason,
          JSON.stringify({ playerId, position: row.position }),
        ),
      db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(guard),
    ]);
  } catch (error) {
    // A concurrent request may have added the same player first.
    const existing = await db
      .prepare(
        'SELECT 1 AS found FROM player_additions WHERE competition_id=? AND player_id=?',
      )
      .bind(competitionId, playerId)
      .first();
    if (existing) return { playerId, status: 'PENDING' };
    throw error;
  }
  return { playerId, status: 'PENDING' };
}
