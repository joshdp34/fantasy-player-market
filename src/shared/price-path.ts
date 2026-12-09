import {
  LIVE_FORMULA_VERSION,
  livePriceCents,
  type PricingConfig,
} from './engine/pricing';

/** One price change: the price in effect from time t (Unix milliseconds). */
export interface PricePoint {
  t: number;
  priceCents: number;
}
export interface PricePath {
  competitionId: string;
  playerId: string;
  serverNow: number;
  points: PricePoint[];
}

/** A published price for the player, from the time it took effect. */
export interface PublishedPrice {
  publishedAt: number;
  priceCents: number;
}
/** A week the player traded in, with its own formula and opening state. */
export interface TradedPeriod {
  formulaVersion: string;
  pricing: PricingConfig;
  openingPriceCents: number;
  openingShares: number;
  /** [time, signed shares] in execution order: purchases positive. */
  trades: [number, number][];
}

/**
 * The player's price over time. Each publication sets the price; under
 * fpm-v2 each trade then moves it along the week's live curve. Only changes
 * are kept, so the path holds no more than the live price showed at the time.
 */
export function pricePath(
  published: PublishedPrice[],
  periods: TradedPeriod[],
): PricePoint[] {
  const events: PricePoint[] = published.map((p) => ({
    t: p.publishedAt,
    priceCents: p.priceCents,
  }));
  for (const period of periods) {
    if (period.formulaVersion !== LIVE_FORMULA_VERSION) continue;
    let net = 0;
    for (const [t, shares] of period.trades) {
      net += shares;
      events.push({
        t,
        priceCents: livePriceCents(
          {
            openingPriceCents: period.openingPriceCents,
            netShares: net,
            startingSharesOutstanding: period.openingShares,
          },
          period.pricing,
        ),
      });
    }
  }
  // A stable sort keeps a publication ahead of trades at the same instant.
  events.sort((a, b) => a.t - b.t);
  const points: PricePoint[] = [];
  for (const event of events)
    if (points.at(-1)?.priceCents !== event.priceCents) points.push(event);
  return points;
}

export const PRICE_RANGES = {
  day: { label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  week: { label: 'Past week', ms: 7 * 24 * 60 * 60 * 1000 },
  all: { label: 'All time', ms: Infinity },
} as const;
export type PriceRange = keyof typeof PRICE_RANGES;

/**
 * The points to draw for a range ending at now: the price in effect when the
 * range starts, every change inside it, and the current price at now.
 */
export function pointsInRange(
  points: PricePoint[],
  range: PriceRange,
  now: number,
): PricePoint[] {
  if (!points.length) return [];
  const start = Math.max(points[0]!.t, now - PRICE_RANGES[range].ms);
  const before = points.filter((p) => p.t <= start).at(-1);
  const inside = points.filter((p) => p.t > start && p.t <= now);
  const shown = [
    ...(before ? [{ t: start, priceCents: before.priceCents }] : []),
    ...inside,
  ];
  const last = shown.at(-1);
  if (last && last.t < now) shown.push({ t: now, priceCents: last.priceCents });
  return shown;
}
