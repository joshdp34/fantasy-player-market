import { NFL } from '../sports';
import { clip, finite, requireCondition, shareCount } from './validation';

export const FORMULA_VERSION = 'fpm-v1';
/** D32: demand moves the price with each trade before kickoff. */
export const LIVE_FORMULA_VERSION = 'fpm-v2';
export const FORMULA_VERSIONS = [FORMULA_VERSION, LIVE_FORMULA_VERSION];
export type FormulaVersion = 'fpm-v1' | 'fpm-v2';
export const WEIGHT_TOLERANCE = 1e-10;
/** The longest supported rating window (D33 uses five games). */
export const MAX_WEIGHTS = 10;

export interface PricingConfig {
  readonly weights: readonly number[];
  readonly basePrice: number;
  readonly performanceMultiplier: number;
  readonly alpha: number;
  readonly lambda: number;
  readonly liquidityFloor: number;
  readonly maxWeeklyChange: number;
  readonly minPrice: number;
  /** Dollars, or null for no maximum (D34). */
  readonly maxPrice: number | null;
}

export const DEFAULT_PRICING: PricingConfig = Object.freeze({
  weights: NFL.weights,
  basePrice: 10,
  performanceMultiplier: 3,
  alpha: 0.25,
  lambda: 0.2,
  liquidityFloor: 200,
  maxWeeklyChange: 0.15,
  minPrice: 5,
  // D34: no maximum share price.
  maxPrice: null,
});

/** Weights are newest first; their count is the rating window. */
export function validateWeights(weights: readonly number[]): void {
  requireCondition(
    Array.isArray(weights) &&
      weights.length >= 1 &&
      weights.length <= MAX_WEIGHTS,
    `Between one and ${MAX_WEIGHTS} performance weights are required`,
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
    priceCents(config.minPrice, 'minPrice') <= maxPriceCents(config),
    'Absolute price bounds are reversed',
  );
}

/** The absolute ceiling in cents; Infinity when there is none (D34). */
function maxPriceCents(config: PricingConfig): number {
  return config.maxPrice === null
    ? Infinity
    : priceCents(config.maxPrice, 'maxPrice');
}

/**
 * The upper limit stored with an initial or entry price. market_prices needs
 * an integer, so no maximum is stored as the largest safe integer.
 */
export function storedUpperLimitCents(config: PricingConfig): number {
  return config.maxPrice === null
    ? Number.MAX_SAFE_INTEGER
    : priceCents(config.maxPrice, 'maxPrice');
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
      fantasyPointsNewestFirst.length <= weights.length,
    `Rating requires zero through ${weights.length} observations`,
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
  // A full window uses the reference weights directly. Only short histories renormalize.
  const full = points.length === weights.length;
  const effectiveWeights = full
    ? [...applicable]
    : applicable.map((value) => value / sum);
  const performanceRating = finite(
    points.reduce(
      (total, point, index) => total + point * applicable[index]!,
      0,
    ) / (full ? 1 : sum),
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
  const boundedPrice = clip(
    targetPrice,
    config.minPrice,
    config.maxPrice ?? Infinity,
  );
  const finalPriceCents = Math.round(boundedPrice * 100);
  return {
    formulaVersion: FORMULA_VERSION,
    config: snapshot(config),
    ...rating,
    targetPrice,
    boundedPrice,
    finalPriceCents,
    absoluteFloorApplied: targetPrice < config.minPrice,
    absoluteCeilingApplied:
      config.maxPrice !== null && targetPrice > config.maxPrice,
  };
}

export interface WeeklyPriceInput extends RatingInput {
  readonly previousPriceCents: number;
  readonly sharesBought: number;
  readonly sharesSold: number;
  readonly startingSharesOutstanding: number;
}

/**
 * fpm-v1 applies the closed week's demand here. fpm-v2 (D32) applied demand to
 * the live price during the week, so it starts from the week's closing live
 * price and skips the demand step. Both bound the result by the opening price.
 */
export function calculateWeeklyPrice(
  input: WeeklyPriceInput,
  config: PricingConfig = DEFAULT_PRICING,
  formulaVersion: FormulaVersion = FORMULA_VERSION,
) {
  validatePricingConfig(config);
  requireCondition(
    FORMULA_VERSIONS.includes(formulaVersion),
    'Unsupported formula version',
  );
  const live = formulaVersion === LIVE_FORMULA_VERSION;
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
  const absoluteUpper = maxPriceCents(config);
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
  const demandDenominator = Math.max(
    startingSharesOutstanding,
    config.liquidityFloor,
  );
  const demand = clip((sharesBought - sharesSold) / demandDenominator, -1, 1);
  const demandAdjustment = config.lambda * demand;
  const closingPriceCents = live
    ? livePriceCents(
        {
          openingPriceCents: previousPriceCents,
          netShares: sharesBought - sharesSold,
          startingSharesOutstanding,
        },
        config,
      )
    : null;
  const fundamentalPrice = finite(
    (1 - config.alpha) * ((closingPriceCents ?? previousPriceCents) / 100) +
      config.alpha * targetPrice,
    'fundamentalPrice',
  );
  const unrestrictedPrice = finite(
    live ? fundamentalPrice : fundamentalPrice * (1 + demandAdjustment),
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
    formulaVersion,
    config: snapshot(config),
    ...rating,
    previousPriceCents,
    ...(live ? { closingPriceCents } : {}),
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

/** Integer-cent limits for one week, from its opening price. */
function weeklyLimits(openingPriceCents: number, config: PricingConfig) {
  const lower = Math.max(
    priceCents(config.minPrice, 'minPrice'),
    Math.ceil(openingPriceCents * (1 - config.maxWeeklyChange) - 1e-8),
  );
  const upper = Math.min(
    maxPriceCents(config),
    Math.floor(openingPriceCents * (1 + config.maxWeeklyChange) + 1e-8),
  );
  requireCondition(lower <= upper, 'Executable cent bounds are reversed');
  return { lower, upper };
}

export interface LiveMarketInput {
  /** The week's published opening price. */
  readonly openingPriceCents: number;
  /** Shares bought minus shares sold so far this week; can be negative. */
  readonly netShares: number;
  readonly startingSharesOutstanding: number;
}

function livePricer(input: LiveMarketInput, config: PricingConfig) {
  validatePricingConfig(config);
  shareCount(input.openingPriceCents, 'openingPriceCents');
  shareCount(input.startingSharesOutstanding, 'startingSharesOutstanding');
  requireCondition(
    Number.isSafeInteger(input.netShares),
    'netShares must be a safe integer',
  );
  const { lower, upper } = weeklyLimits(input.openingPriceCents, config);
  const denominator = Math.max(
    input.startingSharesOutstanding,
    config.liquidityFloor,
  );
  return {
    lower,
    upper,
    denominator,
    at: (net: number) =>
      clip(
        Math.round(
          (input.openingPriceCents / 100) *
            (1 + config.lambda * clip(net / denominator, -1, 1)) *
            100,
        ),
        lower,
        upper,
      ),
  };
}

/**
 * D32 live price: the opening price times (1 + lambda * D), where D uses the
 * week's net shares so far. It is rounded to cents and kept within the week's
 * limits, so it never moves further than settlement could.
 */
export function livePriceCents(
  input: LiveMarketInput,
  config: PricingConfig = DEFAULT_PRICING,
) {
  return livePricer(input, config).at(input.netShares);
}

/**
 * Each share is priced at the live price it meets: a purchase pays the price
 * before each share it adds, and a sale receives the price after each share it
 * removes. Buying and then selling the same shares returns the same amount, and
 * splitting an order does not change its total.
 */
export function liveTradeAmount(
  input: LiveMarketInput & {
    readonly side: 'BUY' | 'SELL';
    readonly quantity: number;
  },
  config: PricingConfig = DEFAULT_PRICING,
) {
  const pricer = livePricer(input, config);
  requireCondition(
    Number.isSafeInteger(input.quantity) && input.quantity > 0,
    'quantity must be a positive safe integer',
  );
  const step = input.side === 'BUY' ? 1 : -1;
  let amount = 0,
    count = 0;
  while (count < input.quantity) {
    const net = input.netShares + (step > 0 ? count : -(count + 1));
    const price = pricer.at(net);
    // Past full demand or a price limit, every remaining share costs the same.
    const flat =
      step > 0
        ? net >= pricer.denominator || price === pricer.upper
        : net <= -pricer.denominator || price === pricer.lower;
    if (flat) {
      amount += price * (input.quantity - count);
      count = input.quantity;
    } else {
      amount += price;
      count++;
    }
    requireCondition(
      Number.isSafeInteger(amount),
      'The trade amount exceeds the safe integer range',
    );
  }
  const after = input.netShares + step * input.quantity;
  return {
    amountCents: amount,
    quoteCents: pricer.at(input.netShares),
    nextQuoteCents: pricer.at(after),
  };
}
