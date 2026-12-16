import type { PricingConfig } from '../../shared/engine/pricing';
import type { ScoredObservation } from '../../shared/engine/history';
import type { RawStats, ScoringConfig } from '../../shared/engine/scoring';
import type { rankPortfolios, valuePortfolio } from '../../shared/portfolio';
export type { TradePreview } from '../../shared/trading-contract';
import { NFL, sportForLeague, type SportDefinition } from '../../shared/sports';

/** A season as people say it: NCAAM seasons are numbered by the year they
 * end, so 2026 is 2025-26. */
export function seasonLabel(league: string | undefined, season: number) {
  return league === 'NCAAM'
    ? `${season - 1}-${String(season).slice(2)}`
    : String(season);
}
/** A competition's sport. Responses without a league are NFL. */
export function sportOf(league?: string | null): SportDefinition {
  try {
    return league ? sportForLeague(league) : NFL;
  } catch {
    return NFL;
  }
}

export interface Session {
  user: { id: string; name: string; role: string } | null;
  csrfToken: string | null;
}
export interface Membership {
  id: string;
  name: string;
  league?: string;
  sport?: string;
  season: number;
  status: string;
  competition_status: string;
}
export interface Explanation {
  observations?: ScoredObservation[];
  targetPrice?: number;
  fundamentalPrice?: number;
  demand?: number;
  demandAdjustment?: number;
  sharesBought?: number;
  sharesSold?: number;
  startingSharesOutstanding?: number;
  lowerLimitCents?: number;
  upperLimitCents?: number;
  unrestrictedPrice?: number;
  config?: PricingConfig;
  fallback?: { performanceRating: number; position: string } | null;
  boundsApplied?: Record<string, boolean>;
}
export interface RecentGame {
  points: number;
  /** The game's start, an ISO UTC time. */
  kickoffAt: string | null;
}
/** A player's team as people know it: the stored name, else the code. */
export const teamLabel = (p: {
  team: string | null;
  teamName?: string | null;
}) => p.teamName ?? p.team ?? 'No team';
export interface Player {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  /** The team's display name when one is stored (basketball team IDs). */
  teamName?: string | null;
  playerStatus: string;
  buyEnabled: number;
  sellEnabled: number;
  /** The current price: live under fpm-v2 (D32), otherwise the published one. */
  priceCents: number;
  /** The period's published opening price. */
  openingPriceCents?: number;
  rating: number;
  targetDollars: number;
  changePercent: number | null;
  recentPoints: number | null;
  /** Points in each game the current price used, newest first. */
  recentGames?: RecentGame[];
  /** D35: when the player locks this week, at his team's first game. */
  locksAt?: number;
  closedDemand: number | null;
  closedVolume: number | null;
  openingShares: number | null;
  explanation: Explanation;
}
export interface Market {
  competitionId: string;
  /** NFL or NCAAM (D33); absent in responses from before D33. */
  league?: string;
  sport?: string;
  /** The last regular-season week; the competition completes after it. */
  finalWeek?: number;
  priceVersionId: string;
  periodId: string;
  publishedAt: number;
  status: string;
  cutoff: number;
  timeZone: string;
  serverNow: number;
  scheduleExpiresAt: number | null;
  week: number;
  season: number;
  memberStatus: string;
  pricing: PricingConfig;
  scoring: ScoringConfig;
  formulaVersion?: string;
  prices: Player[];
}
export interface PlayerDetail {
  playerId: string;
  priceVersionId: string;
  history: {
    period: number;
    priceCents: number;
    targetDollars: number;
    publishedAt: number;
    explanation: Explanation;
  }[];
  league?: string;
  teamName?: string | null;
  /** Basketball rows also carry minutes, which are not scored. */
  observations: {
    observation: ScoredObservation;
    stats: (RawStats & { minutes?: number | null }) | null;
  }[];
  /** The team's games in the current week, earliest first. */
  games: {
    homeTeam: string;
    awayTeam: string;
    homeName?: string;
    awayName?: string;
    kickoffAt: string | null;
    status: string;
    kind?: string;
  }[];
}
export type Portfolio = ReturnType<typeof valuePortfolio> & {
  competitionId: string;
  priceVersionId: string | null;
  asOf: number;
  member: {
    id: string;
    competition_id: string;
    user_id: string;
    status: string;
    starting_cash_cents: number;
    cash_balance_cents: number;
  };
};
export type Rankings = Omit<ReturnType<typeof rankPortfolios>, 'window'> & {
  window: ReturnType<typeof rankPortfolios>['window'] | 'live';
  /** Set on the live ranking (D37): when its values were taken. */
  asOf?: number;
};
export interface Trade {
  id: string;
  playerId: string;
  side: string;
  quantity: number;
  priceCents: number;
  amountCents: number;
  executedAt: number;
  realizedGainCents: number;
}
export interface TradePage {
  trades: Trade[];
  nextCursor: string | null;
}
export interface History {
  snapshots: {
    period: number;
    week: number;
    priceVersionId: string;
    totalCents: number;
    cashCents: number;
    holdingsValueCents: number;
    seasonReturnPercent: number;
  }[];
}
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  signal?: AbortSignal,
  body?: unknown,
  csrf?: string | null,
): Promise<T> {
  const response = await fetch(path, {
    signal,
    credentials: 'same-origin',
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf ?? '',
          },
          body: JSON.stringify(body),
        }),
  });
  const data = (await response.json()) as {
    error?: { code?: string; message?: string };
  };
  if (!response.ok)
    throw new ApiError(
      response.status,
      data.error?.code ?? 'UNAVAILABLE',
      data.error?.message ?? 'The request could not be completed.',
    );
  return data as T;
}
export const money = (cents: number | null | undefined) =>
  cents == null
    ? 'Unavailable'
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
      }).format(cents / 100);
export const percent = (value: number | null | undefined) =>
  value == null ? 'Unavailable' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
export const time = (value: number | string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
/** A lock time in Central time, as a short weekday and time. */
export const lockTime = (value: number) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
/** D35: whether a player is locked. Players lock at the week's close when the
 * response has no player lock. */
export const isLocked = (player: Player, market: Market, now: number) =>
  now >= (player.locksAt ?? market.cutoff);
export const base = (id: string) =>
  `/api/competitions/${encodeURIComponent(id)}`;
export const path = (id: string, view = 'dashboard') =>
  `/competitions/${encodeURIComponent(id)}/${view}`;
export function returnReason(reason: string | null) {
  const reasons: Record<string, string> = {
    NO_PUBLISHED_SNAPSHOT: 'Waiting for a published settlement.',
    INCOMPLETE_WINDOW: 'The full ranking period has not completed.',
    JOINED_DURING_WINDOW: 'Membership began after this window opened.',
    MISSING_SNAPSHOT: 'A period valuation is missing.',
    MISSING_BASELINE: 'The baseline valuation is missing.',
    ZERO_BASELINE: 'The baseline value is zero.',
  };
  return reason
    ? (reasons[reason] ?? 'Return unavailable.')
    : 'From published settlement values.';
}
