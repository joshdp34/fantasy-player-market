import { expect, it } from 'vitest';
import {
  valuePortfolio,
  rankPortfolios,
  type RankingInput,
} from '../../src/shared/portfolio';

it('reconciles a weighted-basis partial sale with current valuation and allocation', () => {
  const result = valuePortfolio({
    startingCashCents: 1000000,
    cashCents: 999800,
    holdings: [
      {
        playerId: 'p',
        name: 'Player',
        position: 'QB',
        quantity: 2,
        basisCents: 667,
        priceCents: 400,
      },
    ],
    realized: [{ playerId: 'p', gainCents: 467 }],
  });
  expect(result).toMatchObject({
    totalValueCents: 1000600,
    holdingsValueCents: 800,
    realizedGainCents: 467,
    unrealizedGainCents: 133,
    totalGainCents: 600,
    seasonReturnPercent: 0.06,
  });
  expect(result.holdings[0]!.averageCostCents).toBe(333.5);
  expect(
    result.cashAllocationPercent! +
      result.positionAllocation[0]!.allocationPercent!,
  ).toBeCloseTo(100, 12);
});
it('handles a fully sold position and preserves realized losses', () => {
  expect(
    valuePortfolio({
      startingCashCents: 1000000,
      cashCents: 999900,
      holdings: [],
      realized: [{ playerId: 'p', gainCents: -100 }],
    }),
  ).toMatchObject({
    holdings: [],
    realizedGainCents: -100,
    unrealizedGainCents: 0,
    totalGainCents: -100,
  });
});
it('fails incomplete prices, arithmetic overflow and inconsistent balances', () => {
  const input = {
    startingCashCents: 1000000,
    cashCents: 1000000,
    holdings: [],
    realized: [],
  };
  expect(() => valuePortfolio({ ...input, cashCents: 999999 })).toThrow(
    'reconcile',
  );
  const h = {
    playerId: 'p',
    name: 'P',
    position: 'WR',
    quantity: 2,
    basisCents: 100,
    priceCents: null,
  };
  expect(() => valuePortfolio({ ...input, holdings: [h] })).toThrow(
    'published price',
  );
  expect(() =>
    valuePortfolio({
      ...input,
      holdings: [{ ...h, priceCents: Number.MAX_SAFE_INTEGER }],
    }),
  ).toThrow('exact cent range');
});
function fixture(): RankingInput {
  return {
    priceVersionId: 'v5',
    targetPeriod: 5,
    members: ['a', 'b', 'c'].map((userId) => ({
      userId,
      username: userId,
      joinedAt: 0,
      startingCashCents: 1000000,
    })),
    periods: Array.from({ length: 5 }, (_, i) => ({
      number: i + 1,
      opensAt: 100 * (i + 1),
      priceVersionId: `v${i + 1}`,
    })),
    snapshots: [
      ...['a', 'b', 'c'].flatMap((userId) =>
        [1000000, 1020000, 1030000, 1100000, 1210000].map((totalCents, i) => ({
          userId,
          period: i + 1,
          totalCents,
        })),
      ),
    ],
  };
}
it('uses published preceding and four-period baselines with shared ranks', () => {
  const input = fixture();
  input.snapshots.find((s) => s.userId === 'c' && s.period === 5)!.totalCents =
    1200000;
  const weekly = rankPortfolios(input, 'weekly');
  expect(weekly.rows.map((r) => r.rank)).toEqual([1, 1, 3]);
  expect(weekly.rows[0]).toMatchObject({
    baselinePeriod: 4,
    baselineCents: 1100000,
    returnPercent: 10,
  });
  expect(rankPortfolios(input, 'four-week').rows[0]).toMatchObject({
    baselinePeriod: 1,
    baselineCents: 1000000,
    returnPercent: 21,
  });
});
it('ranks season-to-date returns from the value entering each season (D22)', () => {
  const input = fixture();
  // Periods 1-3 end the 2026 season; periods 4-5 open 2027.
  input.periods.forEach((period, index) => {
    period.season = index < 3 ? 2026 : 2027;
    period.week = index < 3 ? 16 + index : index - 2;
  });
  input.snapshots.find((s) => s.userId === 'c' && s.period === 5)!.totalCents =
    1200000;
  const current = rankPortfolios(input, 'season-to-date');
  expect(current).toMatchObject({ period: 5, season: 2027, week: 2 });
  expect(current.rows.map((r) => [r.userId, r.rank])).toEqual([
    ['a', 1],
    ['b', 1],
    ['c', 3],
  ]);
  expect(current.rows[0]).toMatchObject({
    baselinePeriod: 3,
    baselineCents: 1030000,
    gainCents: 180000,
  });
  // The first season starts from starting cash.
  input.targetPeriod = 3;
  expect(rankPortfolios(input, 'season-to-date').rows[0]).toMatchObject({
    baselinePeriod: 0,
    baselineCents: 1000000,
    gainCents: 30000,
  });
  // Joining before the season's first period counts; joining after it does not.
  input.targetPeriod = 5;
  input.members[0]!.joinedAt = 350;
  expect(
    rankPortfolios(input, 'season-to-date').rows.find((r) => r.userId === 'a'),
  ).toMatchObject({ rank: 1 });
  input.members[0]!.joinedAt = 401;
  expect(
    rankPortfolios(input, 'season-to-date').rows.find((r) => r.userId === 'a'),
  ).toMatchObject({ rank: null, unavailableReason: 'JOINED_DURING_WINDOW' });
  // Without period seasons the window is unavailable, never guessed.
  input.periods.forEach((period) => delete period.season);
  expect(rankPortfolios(input, 'season-to-date').rows[1]).toMatchObject({
    rank: null,
    unavailableReason: 'INCOMPLETE_WINDOW',
  });
});
it('uses starting cash for the first full window and never fabricates short histories', () => {
  const input = fixture();
  input.targetPeriod = 1;
  input.priceVersionId = 'v1';
  expect(rankPortfolios(input, 'weekly').rows[0]).toMatchObject({
    baselinePeriod: 0,
    baselineCents: 1000000,
    returnPercent: 0,
  });
  expect(rankPortfolios(input, 'four-week').rows[0]).toMatchObject({
    rank: null,
    returnPercent: null,
    unavailableReason: 'INCOMPLETE_WINDOW',
  });
  input.targetPeriod = 4;
  expect(rankPortfolios(input, 'four-week').rows[0]).toMatchObject({
    baselinePeriod: 0,
    returnPercent: 10,
  });
});
it('requires admission by opening for every period, including the exact opening boundary', () => {
  const input = fixture();
  input.members[0]!.joinedAt = 201;
  expect(
    rankPortfolios(input, 'four-week').rows.find((r) => r.userId === 'a'),
  ).toMatchObject({ rank: null, unavailableReason: 'JOINED_DURING_WINDOW' });
  expect(
    rankPortfolios(input, 'weekly').rows.find((r) => r.userId === 'a')!.rank,
  ).toBe(1);
  input.members[0]!.joinedAt = 200;
  expect(
    rankPortfolios(input, 'four-week').rows.find((r) => r.userId === 'a')!.rank,
  ).toBe(1);
  input.members[0]!.joinedAt = 501;
  expect(
    rankPortfolios(input, 'season').rows.find((r) => r.userId === 'a')!.rank,
  ).toBe(1);
});
it('shows missing and zero baselines as unavailable', () => {
  const input = fixture();
  input.snapshots = input.snapshots.filter(
    (s) => !(s.userId === 'a' && s.period === 1),
  );
  input.snapshots.find((s) => s.userId === 'b' && s.period === 1)!.totalCents =
    0;
  expect(
    rankPortfolios(input, 'four-week').rows.map((r) => [
      r.userId,
      r.unavailableReason,
    ]),
  ).toEqual([
    ['c', null],
    ['a', 'MISSING_BASELINE'],
    ['b', 'ZERO_BASELINE'],
  ]);
});
it('distinguishes ratios that round to the same display percentage', () => {
  const input = fixture();
  input.members = input.members.slice(0, 2);
  input.snapshots = [
    { userId: 'a', period: 4, totalCents: 9007199254740000 },
    { userId: 'a', period: 5, totalCents: 9007199254740001 },
    { userId: 'b', period: 4, totalCents: 9007199254740001 },
    { userId: 'b', period: 5, totalCents: 9007199254740002 },
  ];
  const rows = rankPortfolios(input, 'weekly').rows;
  expect(rows.map((r) => [r.userId, r.rank])).toEqual([
    ['a', 1],
    ['b', 2],
  ]);
  expect(rows[0]!.returnPercent!.toFixed(2)).toBe(
    rows[1]!.returnPercent!.toFixed(2),
  );
});
