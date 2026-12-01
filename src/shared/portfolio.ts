export function exactAmount(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new Error('Amount exceeds the exact cent range');
  return result;
}
export function cents(value: number): bigint {
  if (!Number.isSafeInteger(value))
    throw new Error('Invalid integer-cent amount');
  return BigInt(value);
}
export function percentage(numerator: number, denominator: number) {
  return denominator > 0 ? (100 * numerator) / denominator : null;
}
export interface PortfolioInput {
  cashCents: number;
  startingCashCents: number;
  holdings: {
    playerId: string;
    name: string;
    position: string;
    quantity: number;
    basisCents: number;
    priceCents: number | null;
  }[];
  realized: { playerId: string; gainCents: number }[];
}
export function valuePortfolio(input: PortfolioInput) {
  const holdings = input.holdings
    .filter((h) => h.quantity > 0)
    .map((h) => {
      if (h.priceCents === null)
        throw new Error('Held player has no published price');
      const valueCents = exactAmount(cents(h.quantity) * cents(h.priceCents));
      const unrealizedGainCents = exactAmount(
        cents(valueCents) - cents(h.basisCents),
      );
      return {
        ...h,
        valueCents,
        averageCostCents: h.basisCents / h.quantity,
        unrealizedGainCents,
        unrealizedReturnPercent: percentage(unrealizedGainCents, h.basisCents),
      };
    });
  const holdingsValueCents = exactAmount(
    holdings.reduce((sum, h) => sum + cents(h.valueCents), 0n),
  );
  const totalValueCents = exactAmount(
    cents(input.cashCents) + cents(holdingsValueCents),
  );
  const unrealizedGainCents = exactAmount(
    holdings.reduce((sum, h) => sum + cents(h.unrealizedGainCents), 0n),
  );
  const realizedGainCents = exactAmount(
    input.realized.reduce((sum, r) => sum + cents(r.gainCents), 0n),
  );
  const totalGainCents = exactAmount(
    cents(totalValueCents) - cents(input.startingCashCents),
  );
  if (
    cents(totalGainCents) !==
    cents(unrealizedGainCents) + cents(realizedGainCents)
  )
    throw new Error('Portfolio gains do not reconcile');
  return {
    cashCents: input.cashCents,
    startingCashCents: input.startingCashCents,
    holdingsValueCents,
    totalValueCents,
    realizedGainCents,
    unrealizedGainCents,
    totalGainCents,
    seasonReturnPercent: percentage(totalGainCents, input.startingCashCents),
    cashAllocationPercent: percentage(input.cashCents, totalValueCents),
    holdings: holdings.map((h) => ({
      ...h,
      allocationPercent: percentage(h.valueCents, totalValueCents),
    })),
    realizedByPlayer: input.realized,
    positionAllocation: [...new Set(holdings.map((h) => h.position))]
      .sort()
      .map((position) => {
        const valueCents = exactAmount(
          holdings
            .filter((h) => h.position === position)
            .reduce((sum, h) => sum + cents(h.valueCents), 0n),
        );
        return {
          position,
          valueCents,
          allocationPercent: percentage(valueCents, totalValueCents),
        };
      }),
  };
}

export interface RankingInput {
  priceVersionId: string;
  targetPeriod: number | null;
  members: {
    userId: string;
    /** Public username (D19); never the Google profile name. */
    username: string | null;
    joinedAt: number;
    startingCashCents: number;
  }[];
  periods: {
    number: number;
    opensAt: number;
    priceVersionId: string | null;
    /** NFL season and week of the period; required for season-to-date. */
    season?: number;
    week?: number;
  }[];
  /** period is null only for D27 pre-settlement values at the opening prices. */
  snapshots: { userId: string; period: number | null; totalCents: number }[];
}
/** 'season' is the overall ranking by total value; its name predates D17's
 * continuous competition. 'season-to-date' (D22) is the return within the
 * target period's NFL season. */
export type RankingWindow =
  'season' | 'weekly' | 'four-week' | 'season-to-date';
export function rankPortfolios(input: RankingInput, window: RankingWindow) {
  const target = input.targetPeriod;
  const targetPeriod = input.periods.find((p) => p.number === target);
  // A season-to-date window starts at the first period of the target's season,
  // so its baseline is the value entering that season.
  const seasonStart =
    targetPeriod?.season === undefined
      ? null
      : Math.min(
          ...input.periods
            .filter((p) => p.season === targetPeriod.season)
            .map((p) => p.number),
        );
  const rows = input.members.map((member) => {
    const current = input.snapshots.find(
      (s) => s.userId === member.userId && s.period === target,
    );
    let reason: string | null = current ? null : 'NO_PUBLISHED_SNAPSHOT';
    let baselineCents: number | null = member.startingCashCents;
    let baselinePeriod: number | null = null;
    if (window !== 'season' && current && target !== null) {
      const start =
        window === 'weekly'
          ? target
          : window === 'four-week'
            ? target - 3
            : (seasonStart ?? 0);
      const count = target - start + 1;
      const periods = input.periods.filter(
        (p) => p.number >= start && p.number <= target,
      );
      baselinePeriod = start - 1;
      if (
        start < 1 ||
        periods.length !== count ||
        periods.some((p) => !p.priceVersionId)
      )
        reason = 'INCOMPLETE_WINDOW';
      else if (periods.some((p) => member.joinedAt > p.opensAt))
        reason = 'JOINED_DURING_WINDOW';
      else if (
        periods.some(
          (p) =>
            !input.snapshots.some(
              (s) => s.userId === member.userId && s.period === p.number,
            ),
        )
      )
        reason = 'MISSING_SNAPSHOT';
      baselineCents =
        start === 1
          ? member.startingCashCents
          : (input.snapshots.find(
              (s) => s.userId === member.userId && s.period === start - 1,
            )?.totalCents ?? null);
      if (!reason && baselineCents === null) reason = 'MISSING_BASELINE';
    }
    if (!reason && (baselineCents === null || baselineCents <= 0))
      reason = 'ZERO_BASELINE';
    const gainCents =
      !reason && current && baselineCents !== null
        ? exactAmount(cents(current.totalCents) - cents(baselineCents))
        : null;
    return {
      userId: member.userId,
      username: member.username,
      totalCents: current?.totalCents ?? null,
      baselineCents: reason ? null : baselineCents,
      baselinePeriod: reason ? null : baselinePeriod,
      returnPercent:
        gainCents === null ? null : percentage(gainCents, baselineCents!),
      gainCents,
      rank: null as number | null,
      unavailableReason: reason,
    };
  });
  const compare = (a: (typeof rows)[number], b: (typeof rows)[number]) => {
    if (a.unavailableReason || b.unavailableReason)
      return Number(!!a.unavailableReason) - Number(!!b.unavailableReason);
    const delta =
      window === 'season'
        ? cents(a.totalCents!) - cents(b.totalCents!)
        : cents(a.gainCents!) * cents(b.baselineCents!) -
          cents(b.gainCents!) * cents(a.baselineCents!);
    return delta > 0n ? -1 : delta < 0n ? 1 : 0;
  };
  rows.sort(
    (a, b) =>
      compare(a, b) || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
  );
  rows.forEach((row, index) => {
    if (!row.unavailableReason)
      row.rank =
        index > 0 && compare(row, rows[index - 1]!) === 0
          ? rows[index - 1]!.rank
          : index + 1;
  });
  return {
    priceVersionId: input.priceVersionId,
    period: target,
    season: targetPeriod?.season ?? null,
    week: targetPeriod?.week ?? null,
    window,
    rows,
  };
}
