import { describe, expect, it } from 'vitest';
import reference from '../fixtures/pricing-reference.json';
import {
  calculateInitialPrice,
  calculateRating,
  calculateWeeklyPrice,
  DEFAULT_PRICING,
  storedUpperLimitCents,
  livePriceCents,
  liveTradeAmount,
  median,
  validatePricingConfig,
  type PricingConfig,
} from '../../src/shared/engine/pricing';

const weekly = (
  overrides: Partial<Parameters<typeof calculateWeeklyPrice>[0]> = {},
  config: PricingConfig = DEFAULT_PRICING,
) => calculateWeeklyPrice({ ...reference.input, ...overrides }, config);

describe('pricing reference', () => {
  it('reproduces every reference intermediate and the exact executable cents', () => {
    const result = calculateWeeklyPrice(reference.input, reference.config);
    expect(result.formulaVersion).toBe(reference.formulaVersion);
    for (const [field, expected] of Object.entries(reference.expected)) {
      const actual = result[field as keyof typeof reference.expected];
      if (field.endsWith('Cents')) expect(actual).toBe(expected);
      else
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
          reference.comparison.floatingPointAbsoluteTolerance,
        );
    }
    expect(result.fundamentalPrice).toBeCloseTo(62.725, 10);
    expect(result.config).not.toBe(reference.config);
    expect(result.config.weights).not.toBe(reference.config.weights);
  });

  it('does not clamp a negative target or fundamental before final bounds', () => {
    const result = weekly({ fantasyPointsNewestFirst: [-100, -100, -100] });
    expect(result.targetPrice).toBe(-290);
    expect(result.fundamentalPrice).toBe(-27.5);
    expect(result.unrestrictedPrice).toBe(-28.6);
    expect(result.finalPriceCents).toBe(5100);
    expect(result.boundsApplied.weeklyFloor).toBe(true);
  });

  it('renormalizes short histories without adding zero games', () => {
    expect(calculateRating([25]).performanceRating).toBe(25);
    const two = calculateRating([25, 18]);
    expect(two.performanceRating).toBeCloseTo(22.375, 12);
    expect(two.effectiveWeights[0]).toBeCloseTo(0.625, 12);
    expect(two.effectiveWeights[1]).toBeCloseTo(0.375, 12);
    expect(calculateRating([0]).performanceRating).toBe(0);
    expect(() => calculateRating([])).toThrow(/positional median/);
    expect(() => calculateRating([1, 2, 3, 4])).toThrow();
  });

  it('uses an explicitly supplied fallback with its snapshot provenance', () => {
    const fallback = {
      performanceRating: 15,
      position: 'WR',
      snapshotId: 'initial-cohort-1',
    };
    const result = calculateInitialPrice({
      fantasyPointsNewestFirst: [],
      fallback,
    });
    expect(result.finalPriceCents).toBe(5500);
    expect(result.effectiveWeights).toEqual([]);
    expect(result.fallback).toEqual(fallback);
    expect(result.fallback).not.toBe(fallback);
    expect(calculateRating([10], undefined, fallback).fallback).toBeNull();
  });

  it('calculates odd/even medians without mutating the cohort', () => {
    const values = [30, -10, 20, 10];
    expect(median(values)).toBe(15);
    expect(median([20, 10, 30])).toBe(20);
    expect(median([-10])).toBe(-10);
    expect(values).toEqual([30, -10, 20, 10]);
    expect(() => median([])).toThrow();
    expect(() => median([NaN])).toThrow();
  });
});

// Before D34 the default had a $200 maximum. A settings version can still
// carry one, and published periods replay with theirs.
const CAPPED: PricingConfig = { ...DEFAULT_PRICING, maxPrice: 200 };

describe('price boundaries', () => {
  it.each([
    [-100, 500],
    [0, 1000],
    [25, 8500],
    [100, 31000],
  ])(
    'initializes rating %s at %s cents without a weekly limit or demand',
    (rating, cents) => {
      expect(
        calculateInitialPrice({ fantasyPointsNewestFirst: [rating] })
          .finalPriceCents,
      ).toBe(cents);
    },
  );

  it('caps an initial price only when the settings have a maximum', () => {
    const capped = calculateInitialPrice(
      { fantasyPointsNewestFirst: [100] },
      CAPPED,
    );
    expect(capped.finalPriceCents).toBe(20000);
    expect(capped.absoluteCeilingApplied).toBe(true);
    expect(
      calculateInitialPrice({ fantasyPointsNewestFirst: [100] })
        .absoluteCeilingApplied,
    ).toBe(false);
  });

  it('lets a price pass $200 by the weekly limit when there is no maximum (D34)', () => {
    const result = weekly({
      previousPriceCents: 20000,
      fantasyPointsNewestFirst: [1000],
    });
    expect(result.finalPriceCents).toBe(23000);
    expect(result.upperLimitCents).toBe(23000);
    expect(result.boundsApplied.absoluteCeiling).toBe(false);
    expect(result.boundsApplied.weeklyCeiling).toBe(true);
    expect(storedUpperLimitCents(DEFAULT_PRICING)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(storedUpperLimitCents(CAPPED)).toBe(20000);
  });

  it.each([
    [0, 0, 0],
    [100, 0, 0.5],
    [0, 100, -0.5],
    [10000, 0, 1],
    [0, 10000, -1],
  ])(
    'uses the liquidity floor and clips demand: bought %s sold %s',
    (sharesBought, sharesSold, demand) => {
      const result = weekly({
        startingSharesOutstanding: 0,
        sharesBought,
        sharesSold,
      });
      expect(result.demandDenominator).toBe(200);
      expect(result.demand).toBe(demand);
    },
  );

  it('uses opening ownership as the denominator', () => {
    expect(weekly({ sharesBought: 500, sharesSold: 0 }).demand).toBe(1);
    expect(weekly({ sharesBought: 500, sharesSold: 500 }).demand).toBe(0);
  });

  it('applies both absolute endpoints', () => {
    const low = weekly({
      previousPriceCents: 500,
      fantasyPointsNewestFirst: [-100],
    });
    const high = weekly(
      {
        previousPriceCents: 20000,
        fantasyPointsNewestFirst: [1000],
      },
      CAPPED,
    );
    expect(low.finalPriceCents).toBe(500);
    expect(low.boundsApplied.absoluteFloor).toBe(true);
    expect(high.finalPriceCents).toBe(20000);
    expect(high.boundsApplied.absoluteCeiling).toBe(true);
  });

  it('uses inward cent limits and the reference epsilon at exact boundaries', () => {
    const low = weekly({
      previousPriceCents: 601,
      fantasyPointsNewestFirst: [-1000],
    });
    const high = weekly({
      previousPriceCents: 601,
      fantasyPointsNewestFirst: [1000],
    });
    expect(low.lowerLimitCents).toBe(511);
    expect(high.upperLimitCents).toBe(691);
    expect(low.finalPriceCents).toBe(511);
    expect(high.finalPriceCents).toBe(691);
    expect(weekly({ previousPriceCents: 600 }).upperLimitCents).toBe(690);
    expect(weekly({ previousPriceCents: 600 }).lowerLimitCents).toBe(510);
  });

  it('rounds half cents upward and keeps unrounded intermediates', () => {
    const config = {
      ...DEFAULT_PRICING,
      basePrice: 10.125,
      performanceMultiplier: 0,
      alpha: 1,
      lambda: 0,
    };
    const result = weekly({ previousPriceCents: 1000 }, config);
    expect(result.unrestrictedPrice).toBe(10.125);
    expect(result.finalPriceCents).toBe(1013);
    expect(
      calculateInitialPrice({ fantasyPointsNewestFirst: [0] }, config)
        .finalPriceCents,
    ).toBe(1013);
  });

  it('permits a zero weekly limit', () => {
    expect(
      weekly({}, { ...DEFAULT_PRICING, maxWeeklyChange: 0 }).finalPriceCents,
    ).toBe(6000);
  });

  it('keeps integer-cent prices within both restrictions across every default starting cent', () => {
    for (
      let previousPriceCents = 500;
      previousPriceCents <= 20000;
      previousPriceCents++
    ) {
      for (const [points, bought, sold] of [
        [-1000, 0, 10000],
        [1000, 10000, 0],
        [20.3, 1, 0],
      ]) {
        const result = weekly(
          {
            previousPriceCents,
            fantasyPointsNewestFirst: [points!],
            sharesBought: bought!,
            sharesSold: sold!,
            startingSharesOutstanding: 0,
          },
          CAPPED,
        );
        expect(Number.isSafeInteger(result.finalPriceCents)).toBe(true);
        expect(result.finalPriceCents).toBeGreaterThanOrEqual(
          Math.max(500, Math.ceil((previousPriceCents * 85) / 100)),
        );
        expect(result.finalPriceCents).toBeLessThanOrEqual(
          Math.min(20000, Math.floor((previousPriceCents * 115) / 100)),
        );
      }
    }
  });
});

describe('pricing validation', () => {
  it.each([
    { weights: [0.5, 0.3] },
    { weights: [0.5, 0.3, 0.3] },
    { weights: [-0.1, 0.5, 0.6] },
    { weights: [0, 0.5, 0.5] },
    { weights: [NaN, 0.3, 0.2] },
    { liquidityFloor: 0 },
    { liquidityFloor: -1 },
    { alpha: 1.01 },
    { alpha: -0.1 },
    { lambda: -1 },
    { lambda: 2 },
    { maxWeeklyChange: 1 },
    { maxWeeklyChange: -0.01 },
    { minPrice: 0 },
    { minPrice: 5.001 },
    { maxPrice: 4 },
    { maxPrice: Infinity },
    { basePrice: -1 },
    { performanceMultiplier: -1 },
    { performanceMultiplier: NaN },
  ])('rejects invalid configuration %j', (override) => {
    expect(() =>
      validatePricingConfig({ ...DEFAULT_PRICING, ...override }),
    ).toThrow();
  });

  it('accepts weights at the documented tolerance and rejects outside it', () => {
    expect(() =>
      validatePricingConfig({
        ...DEFAULT_PRICING,
        weights: [0.5, 0.3, 0.20000000001],
      }),
    ).not.toThrow();
    expect(() =>
      validatePricingConfig({
        ...DEFAULT_PRICING,
        weights: [0.5, 0.3, 0.200000001],
      }),
    ).toThrow();
  });

  it.each([
    { sharesBought: 0.5 },
    { sharesSold: -1 },
    { startingSharesOutstanding: NaN },
    { sharesBought: Number.MAX_SAFE_INTEGER + 1 },
    { previousPriceCents: 499 },
    { previousPriceCents: 6000.5 },
    { fantasyPointsNewestFirst: [Infinity] },
    { fantasyPointsNewestFirst: [NaN] },
  ])('rejects invalid input %j', (override) => {
    expect(() => weekly(override)).toThrow();
  });

  it('rejects a previous price above a maximum when there is one', () => {
    expect(() => weekly({ previousPriceCents: 20001 }, CAPPED)).toThrow();
    expect(() => weekly({ previousPriceCents: 20001 })).not.toThrow();
  });

  it('rejects finite inputs whose calculations overflow', () => {
    expect(() =>
      weekly({ fantasyPointsNewestFirst: [Number.MAX_VALUE] }),
    ).toThrow(/finite/);
  });
});

describe('live prices (D32)', () => {
  const market = (netShares: number, startingSharesOutstanding = 0) => ({
    openingPriceCents: 10000,
    netShares,
    startingSharesOutstanding,
  });
  it('moves with net shares and stays within the weekly limits', () => {
    expect(livePriceCents(market(0))).toBe(10000);
    expect(livePriceCents(market(100))).toBe(11000);
    expect(livePriceCents(market(-37))).toBe(9630);
    expect(livePriceCents(market(150))).toBe(11500);
    expect(livePriceCents(market(400))).toBe(11500);
    expect(livePriceCents(market(-400))).toBe(8500);
    // Opening ownership above the liquidity floor slows the movement.
    expect(livePriceCents(market(100, 1000))).toBe(10200);
    expect(
      livePriceCents({ ...market(1000), openingPriceCents: 19000 }, CAPPED),
    ).toBe(20000);
    // D34: without a maximum only the weekly limit applies.
    expect(livePriceCents({ ...market(1000), openingPriceCents: 19000 })).toBe(
      21850,
    );
  });

  it('prices each share at the live price it meets', () => {
    expect(liveTradeAmount({ ...market(0), side: 'BUY', quantity: 3 })).toEqual(
      { amountCents: 30030, quoteCents: 10000, nextQuoteCents: 10030 },
    );
    expect(
      liveTradeAmount({ ...market(3), side: 'SELL', quantity: 3 }),
    ).toEqual({ amountCents: 30030, quoteCents: 10030, nextQuoteCents: 10000 });
    // Past the weekly limit every share costs the limit price.
    expect(
      liveTradeAmount({ ...market(140), side: 'BUY', quantity: 100 })
        .amountCents,
    ).toBe(
      11400 +
        11410 +
        11420 +
        11430 +
        11440 +
        11450 +
        11460 +
        11470 +
        11480 +
        11490 +
        90 * 11500,
    );
  });

  it('makes round trips and split orders cost the same as one order', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 500; i++) {
      const opening = 500 + Math.floor(random() * 19500);
      const owned = Math.floor(random() * 3000);
      const net = Math.floor(random() * 1200) - 600;
      const quantity = 1 + Math.floor(random() * 80);
      const split = 1 + Math.floor(random() * quantity);
      const input = {
        openingPriceCents: opening,
        startingSharesOutstanding: owned,
      };
      const buy = liveTradeAmount({
        ...input,
        netShares: net,
        side: 'BUY',
        quantity,
      });
      const sell = liveTradeAmount({
        ...input,
        netShares: net + quantity,
        side: 'SELL',
        quantity,
      });
      expect(sell.amountCents).toBe(buy.amountCents);
      const part = (netShares: number, q: number) =>
        q === 0
          ? 0
          : liveTradeAmount({ ...input, netShares, side: 'BUY', quantity: q })
              .amountCents;
      expect(part(net, split) + part(net + split, quantity - split)).toBe(
        buy.amountCents,
      );
    }
  });

  it('settles fpm-v2 from the closing live price without another demand step', () => {
    const v2 = calculateWeeklyPrice(
      reference.input,
      reference.config,
      'fpm-v2',
    );
    // 100 net shares of 500 held: 6000 * (1 + 0.2 * 0.2) = 6240.
    expect(v2.closingPriceCents).toBe(6240);
    expect(v2.fundamentalPrice).toBeCloseTo(0.75 * 62.4 + 0.25 * 70.9, 10);
    expect(v2.unrestrictedPrice).toBe(v2.fundamentalPrice);
    // 64.525 is just under a half cent in floating point; Math.round gives 6452.
    expect(v2.finalPriceCents).toBe(6452);
    expect(v2.demand).toBe(0.2);
    expect(v2.formulaVersion).toBe('fpm-v2');
    // fpm-v1 output is unchanged.
    expect(
      calculateWeeklyPrice(reference.input, reference.config),
    ).not.toHaveProperty('closingPriceCents');
    expect(() =>
      calculateWeeklyPrice(
        reference.input,
        reference.config,
        'fpm-v3' as 'fpm-v2',
      ),
    ).toThrow(/Unsupported formula/);
  });
});
