import { clip, finite, requireCondition, shareCount } from './validation';

export const FORMULA_VERSION = 'fpm-v1';
export const WEIGHT_TOLERANCE = 1e-10;

export interface PricingConfig {
  readonly weights: readonly number[];
  readonly basePrice: number;
  readonly performanceMultiplier: number;
  readonly alpha: number;
  readonly lambda: number;
  readonly liquidityFloor: number;
  readonly maxWeeklyChange: number;
  readonly minPrice: number;
  readonly maxPrice: number;
}

export const DEFAULT_PRICING: PricingConfig = Object.freeze({
  weights: Object.freeze([0.5, 0.3, 0.2]),
  basePrice: 10,
  performanceMultiplier: 3,
  alpha: 0.25,
  lambda: 0.2,
  liquidityFloor: 200,
  maxWeeklyChange: 0.15,
  minPrice: 5,
  maxPrice: 200,
});

export function validateWeights(weights: readonly number[]): void {
  requireCondition(
    Array.isArray(weights) && weights.length === 3,
    'Exactly three performance weights are required',
  );
  let sum = 0;
  for (const weight of weights) {
    requireCondition(
      finite(weight, 'weight') >= 0,
      'Weights cannot be negative',
    );
    sum += weight;
  }
  requireCondition(
    Math.abs(sum - 1) <= WEIGHT_TOLERANCE,
    'Weights must total one within 1e-10',
  );
  requireCondition(
    weights[0]! > 0,
    'The newest weight must be positive for one-game histories',
  );
}

function priceCents(price: number, name: string): number {
  finite(price, name);
  const cents = Math.round(price * 100);
  requireCondition(
    Number.isSafeInteger(cents) &&
      cents > 0 &&
      Math.abs(price * 100 - cents) <= 1e-8,
    `${name} must be positive and expressible in safe integer cents`,
  );
  return cents;
}

export function validatePricingConfig(config: PricingConfig): void {
  requireCondition(
    config !== null && typeof config === 'object',
    'Pricing configuration is required',
  );
  validateWeights(config.weights);
  for (const name of ['basePrice', 'performanceMultiplier'] as const) {
    requireCondition(
      finite(config[name], name) >= 0,
      `${name} cannot be negative`,
    );
  }
  for (const name of ['alpha', 'lambda'] as const) {
    requireCondition(
      finite(config[name], name) >= 0 && config[name] <= 1,
      `${name} must be between zero and one`,
    );
  }
  requireCondition(
    finite(config.liquidityFloor, 'liquidityFloor') > 0,
    'liquidityFloor must be positive',
  );
  requireCondition(
    finite(config.maxWeeklyChange, 'maxWeeklyChange') >= 0 &&
      config.maxWeeklyChange < 1,
    'maxWeeklyChange must be at least zero and less than one',
  );
  requireCondition(
    priceCents(config.minPrice, 'minPrice') <=
      priceCents(config.maxPrice, 'maxPrice'),
    'Absolute price bounds are reversed',
  );
}

// A fallback's cohort is calculated outside the numerical rating function.
export interface RatingFallback {
  readonly performanceRating: number;
  readonly snapshotId: string;
  readonly position: string;
}

export function calculateRating(
  fantasyPointsNewestFirst: readonly number[],
  weights: readonly number[] = DEFAULT_PRICING.weights,
  fallback?: RatingFallback,
) {
  validateWeights(weights);
  requireCondition(
    Array.isArray(fantasyPointsNewestFirst) &&
      fantasyPointsNewestFirst.length <= 3,
    'Rating requires zero through three observations',
  );
  const points = Array.from(fantasyPointsNewestFirst, (point) =>
    finite(point, 'fantasyPoints'),
  );
  if (points.length === 0) {
    requireCondition(
      fallback !== undefined &&
        !!fallback.snapshotId?.trim() &&
        !!fallback.position?.trim(),
      'No history: a positional median with snapshot provenance is required',
    );
    return {
      performanceRating: finite(
        fallback.performanceRating,
        'positional median',
      ),
      fantasyPointsNewestFirst: points,
      effectiveWeights: [] as number[],
      fallback: { ...fallback },
    };
  }
  const applicable = weights.slice(0, points.length);
  const sum = applicable.reduce((total, value) => total + value, 0);
  // Three-game ratings use the reference weights directly. Only short histories renormalize.
  const effectiveWeights =
    points.length === 3
      ? [...applicable]
      : applicable.map((value) => value / sum);
  const performanceRating = finite(
    points.reduce(
      (total, point, index) => total + point * applicable[index]!,
      0,
    ) / (points.length === 3 ? 1 : sum),
    'performanceRating',
  );
  return {
    performanceRating,
    fantasyPointsNewestFirst: points,
    effectiveWeights,
    fallback: null,
  };
}

export function median(values: readonly number[]): number {
  requireCondition(values.length > 0, 'A median requires a nonempty cohort');
  const sorted = Array.from(values, (value) =>
    finite(value, 'cohort rating'),
  ).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : finite(sorted[middle - 1]! / 2 + sorted[middle]! / 2, 'median');
}

interface RatingInput {
  readonly fantasyPointsNewestFirst: readonly number[];
  readonly fallback?: RatingFallback;
}

function snapshot(config: PricingConfig): PricingConfig {
  return { ...config, weights: [...config.weights] };
}

export function calculateInitialPrice(
  input: RatingInput,
  config: PricingConfig = DEFAULT_PRICING,
) {
  validatePricingConfig(config);
  const rating = calculateRating(
    input.fantasyPointsNewestFirst,
    config.weights,
    input.fallback,
  );
  const targetPrice = finite(
    config.basePrice + config.performanceMultiplier * rating.performanceRating,
    'targetPrice',
  );
  const boundedPrice = clip(targetPrice, config.minPrice, config.maxPrice);
  const finalPriceCents = Math.round(boundedPrice * 100);
  return {
    formulaVersion: FORMULA_VERSION,
    config: snapshot(config),
    ...rating,
    targetPrice,
    boundedPrice,
    finalPriceCents,
    absoluteFloorApplied: targetPrice < config.minPrice,
    absoluteCeilingApplied: targetPrice > config.maxPrice,
  };
}

export interface WeeklyPriceInput extends RatingInput {
  readonly previousPriceCents: number;
  readonly sharesBought: number;
  readonly sharesSold: number;
  readonly startingSharesOutstanding: number;
}

export function calculateWeeklyPrice(
  input: WeeklyPriceInput,
  config: PricingConfig = DEFAULT_PRICING,
) {
  validatePricingConfig(config);
  const {
    previousPriceCents,
    sharesBought,
    sharesSold,
    startingSharesOutstanding,
  } = input;
  for (const [name, value] of Object.entries({
    previousPriceCents,
    sharesBought,
    sharesSold,
    startingSharesOutstanding,
  }))
    shareCount(value, name);
  const absoluteLower = priceCents(config.minPrice, 'minPrice');
  const absoluteUpper = priceCents(config.maxPrice, 'maxPrice');
  requireCondition(
    previousPriceCents >= absoluteLower && previousPriceCents <= absoluteUpper,
    'Previous price is outside the applicable absolute bounds',
  );
  const rating = calculateRating(
    input.fantasyPointsNewestFirst,
    config.weights,
    input.fallback,
  );
  const targetPrice = finite(
    config.basePrice + config.performanceMultiplier * rating.performanceRating,
    'targetPrice',
  );
  const fundamentalPrice = finite(
    (1 - config.alpha) * (previousPriceCents / 100) +
      config.alpha * targetPrice,
    'fundamentalPrice',
  );
  const demandDenominator = Math.max(
    startingSharesOutstanding,
    config.liquidityFloor,
  );
  const demand = clip((sharesBought - sharesSold) / demandDenominator, -1, 1);
  const demandAdjustment = config.lambda * demand;
  const unrestrictedPrice = finite(
    fundamentalPrice * (1 + demandAdjustment),
    'unrestrictedPrice',
  );
  const weeklyLower = Math.ceil(
    previousPriceCents * (1 - config.maxWeeklyChange) - 1e-8,
  );
  const weeklyUpper = Math.floor(
    previousPriceCents * (1 + config.maxWeeklyChange) + 1e-8,
  );
  const lowerLimitCents = Math.max(absoluteLower, weeklyLower);
  const upperLimitCents = Math.min(absoluteUpper, weeklyUpper);
  requireCondition(
    lowerLimitCents <= upperLimitCents,
    'Executable cent bounds are reversed',
  );
  const roundedUnrestrictedCents = finite(
    Math.round(unrestrictedPrice * 100),
    'roundedUnrestrictedCents',
  );
  const finalPriceCents = clip(
    roundedUnrestrictedCents,
    lowerLimitCents,
    upperLimitCents,
  );
  return {
    formulaVersion: FORMULA_VERSION,
    config: snapshot(config),
    ...rating,
    previousPriceCents,
    targetPrice,
    fundamentalPrice,
    sharesBought,
    sharesSold,
    startingSharesOutstanding,
    demandDenominator,
    demand,
    demandAdjustment,
    unrestrictedPrice,
    roundedUnrestrictedCents,
    lowerLimitCents,
    upperLimitCents,
    finalPriceCents,
    percentageChange:
      (100 * (finalPriceCents - previousPriceCents)) / previousPriceCents,
    boundsApplied: {
      absoluteFloor:
        roundedUnrestrictedCents < absoluteLower &&
        lowerLimitCents === absoluteLower,
      absoluteCeiling:
        roundedUnrestrictedCents > absoluteUpper &&
        upperLimitCents === absoluteUpper,
      weeklyFloor:
        roundedUnrestrictedCents < weeklyLower &&
        lowerLimitCents === weeklyLower,
      weeklyCeiling:
        roundedUnrestrictedCents > weeklyUpper &&
        upperLimitCents === weeklyUpper,
    },
  };
}
