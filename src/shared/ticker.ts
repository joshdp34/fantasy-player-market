/** Price ticker: the biggest moves since last week, grouped by position. */
export interface TickerPrice {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  /** The current price: live under fpm-v2, otherwise published. */
  priceCents: number;
  /** Last week's published price; null before the first settlement. */
  previousCents: number | null;
}
export interface TickerMover {
  playerId: string;
  name: string;
  team: string | null;
  priceCents: number;
  changePercent: number;
}
export interface Ticker {
  competitionId: string;
  week: number;
  positions: { position: string; movers: TickerMover[] }[];
}

/** NFL order, used when a caller names no league's positions. */
export const TICKER_POSITIONS = ['QB', 'RB', 'WR', 'TE'];
export const MOVERS_PER_POSITION = 20;

/**
 * Up to `limit` players per position with the largest change in either
 * direction, positions in the league's order (QB, RB, WR, TE for the NFL; G,
 * F, C for NCAAM). Players with no earlier price or no change are left out.
 */
export function selectMovers(
  prices: readonly TickerPrice[],
  limit = MOVERS_PER_POSITION,
  order: readonly string[] = TICKER_POSITIONS,
) {
  const groups = new Map<string, TickerMover[]>();
  for (const p of prices) {
    if (!p.previousCents || p.priceCents === p.previousCents) continue;
    const mover = {
      playerId: p.playerId,
      name: p.name,
      team: p.team,
      priceCents: p.priceCents,
      changePercent: (100 * (p.priceCents - p.previousCents)) / p.previousCents,
    };
    groups.set(p.position, [...(groups.get(p.position) ?? []), mover]);
  }
  const rank = (position: string) => {
    const index = order.indexOf(position);
    return index < 0 ? order.length : index;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([position, movers]) => ({
      position,
      movers: movers
        .sort(
          (a, b) =>
            Math.abs(b.changePercent) - Math.abs(a.changePercent) ||
            a.name.localeCompare(b.name),
        )
        .slice(0, limit),
    }));
}
