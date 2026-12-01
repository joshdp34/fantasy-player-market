import type { PricingConfig } from '../../shared/engine/pricing';
import type { ScoredObservation } from '../../shared/engine/history';
import type { RawStats, ScoringConfig } from '../../shared/engine/scoring';
import type { rankPortfolios, valuePortfolio } from '../../shared/portfolio';
export type { TradePreview } from '../../shared/trading-contract';

export interface Session {
  user: { id: string; name: string; role: string } | null;
  csrfToken: string | null;
}
export interface Membership {
  id: string;
  name: string;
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
export interface Player {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  playerStatus: string;
  buyEnabled: number;
  sellEnabled: number;
  priceCents: number;
  rating: number;
  targetDollars: number;
  changePercent: number | null;
  recentPoints: number | null;
  closedDemand: number | null;
  closedVolume: number | null;
  openingShares: number | null;
  explanation: Explanation;
}
export interface Market {
  competitionId: string;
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
  observations: { observation: ScoredObservation; stats: RawStats | null }[];
  game: {
    homeTeam: string;
    awayTeam: string;
    kickoffAt: string | null;
    status: string;
  } | null;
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
export type Rankings = ReturnType<typeof rankPortfolios>;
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
