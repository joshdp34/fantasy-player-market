import {
  calculateWeeklyPrice,
  DEFAULT_PRICING,
} from '../../src/shared/engine/pricing';
import { scoreStats } from '../../src/shared/engine/scoring';
import { NCAAM } from '../../src/shared/sports';

interface Row {
  game: { id: string; kind: string; kickoffAt: string | null };
  participation: string;
  stats: Record<string, number> | null;
}

/**
 * Recomputes a published NCAAM settlement from the raw import chunks with the
 * shared engine alone: regular-season PLAYED games score their box score,
 * DID_NOT_PLAY games score zero, and nothing else is an observation (D33
 * items 7-9). The five newest observations rate the player, and the price
 * uses the published row's previous price, opening shares and demand. An
 * added player's history starts after entry (D21). Players
 * entering at the median (D21) and players with no observation are counted
 * but not recomputed.
 */
export async function checkPublishedWeek(
  db: D1Database,
  competitionId: string,
  priceVersionId: string,
  weeks: Map<string, string[]>,
  /** D21: an added player's history starts at this time, after entry. */
  historyStarts: Map<string, number> = new Map(),
) {
  const games = new Map<string, Map<string, { at: number; points: number }>>();
  for (const bodies of weeks.values())
    for (const body of bodies)
      for (const record of (
        JSON.parse(body) as {
          records: { player: { id: string }; games: Row[] }[];
        }
      ).records) {
        const id = `espn:${record.player.id}`;
        let mine = games.get(id);
        if (!mine) games.set(id, (mine = new Map()));
        for (const row of record.games) {
          if (row.game.kind !== 'REGULAR' || row.game.kickoffAt === null)
            continue;
          const points =
            row.participation === 'PLAYED'
              ? scoreStats(row.stats!, NCAAM.scoring).fantasyPoints
              : row.participation === 'DID_NOT_PLAY'
                ? 0
                : null;
          if (points !== null)
            mine.set(row.game.id, {
              at: Date.parse(row.game.kickoffAt),
              points,
            });
        }
      }
  const { results } = await db
    .prepare(
      `SELECT player_id AS playerId,previous_price_cents AS previous,starting_shares_outstanding AS shares,shares_bought AS bought,
      shares_sold AS sold,final_price_cents AS finalCents FROM market_prices WHERE competition_id=? AND price_version_id=?`,
    )
    .bind(competitionId, priceVersionId)
    .all<{
      playerId: string;
      previous: number | null;
      shares: number;
      bought: number;
      sold: number;
      finalCents: number;
    }>();
  let rated = 0;
  const mismatches: string[] = [];
  for (const row of results) {
    if (row.previous === null) continue;
    const start = historyStarts.get(row.playerId) ?? -Infinity;
    const newest = [...(games.get(row.playerId)?.values() ?? [])]
      .filter((o) => o.at >= start)
      .sort((a, b) => b.at - a.at)
      .slice(0, NCAAM.weights.length);
    if (!newest.length) continue;
    const expected = calculateWeeklyPrice(
      {
        previousPriceCents: row.previous,
        startingSharesOutstanding: row.shares,
        sharesBought: row.bought,
        sharesSold: row.sold,
        fantasyPointsNewestFirst: newest.map((o) => o.points),
      },
      { ...DEFAULT_PRICING, weights: NCAAM.weights },
      'fpm-v2',
    );
    rated++;
    if (expected.finalPriceCents !== row.finalCents)
      mismatches.push(
        `${row.playerId}: expected ${expected.finalPriceCents}, published ${row.finalCents}`,
      );
  }
  if (mismatches.length)
    throw new Error(
      `${mismatches.length} prices differ:\n${mismatches.slice(0, 10).join('\n')}`,
    );
  return { prices: results.length, rated };
}
