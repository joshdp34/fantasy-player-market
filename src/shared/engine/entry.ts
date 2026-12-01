import { requireCondition } from './validation';

export interface EntryCohortMember {
  readonly playerId: string;
  readonly priceCents: number;
}

/**
 * D21 entry price for a player added after initialization: the median of the
 * published prices of buy-eligible players at the same position. An even
 * cohort uses the mean of its two central prices, rounded to cents with
 * JavaScript Math.round, as in the executable rounding step. The median of
 * bounded prices is always within the same absolute bounds.
 */
export function medianEntryPrice(cohort: readonly EntryCohortMember[]) {
  requireCondition(
    cohort.length > 0,
    'No priced players at this position: an entry price is unavailable',
  );
  for (const member of cohort)
    requireCondition(
      Number.isSafeInteger(member.priceCents) && member.priceCents > 0,
      'Cohort prices must be positive integer cents',
    );
  const sorted = [...cohort].sort(
    (a, b) =>
      a.priceCents - b.priceCents || a.playerId.localeCompare(b.playerId),
  );
  const middle = Math.floor(sorted.length / 2);
  // Half of an integer sum is exact in floating point, so the halfway case
  // rounds as Math.round specifies. Converting through dollars would not be exact.
  const medianCents =
    sorted.length % 2
      ? sorted[middle]!.priceCents
      : (sorted[middle - 1]!.priceCents + sorted[middle]!.priceCents) / 2;
  return {
    medianCents,
    finalPriceCents: Math.round(medianCents),
    cohort: sorted.map(({ playerId, priceCents }) => ({
      playerId,
      priceCents,
    })),
  };
}
