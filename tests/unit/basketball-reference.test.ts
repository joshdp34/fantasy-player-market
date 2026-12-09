import { describe, expect, it } from 'vitest';
import reference from '../fixtures/basketball-reference.json';
import {
  calculateRating,
  calculateWeeklyPrice,
  DEFAULT_PRICING,
} from '../../src/shared/engine/pricing';
import {
  scoreStats,
  type ScoringConfig,
} from '../../src/shared/engine/scoring';
import { NCAAM } from '../../src/shared/sports';

const tolerance = reference.comparison.floatingPointAbsoluteTolerance;
const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);

describe('basketball reference (D33)', () => {
  it('scores the Yahoo formula from raw box score statistics', () => {
    const result = scoreStats(
      reference.scoring.stats,
      NCAAM.scoring as ScoringConfig,
    );
    for (const [stat, expected] of Object.entries(
      reference.scoring.expected.contributions,
    ))
      near(result.contributions[stat]!, expected);
    near(result.fantasyPoints, reference.scoring.expected.fantasyPoints);
  });

  it('uses the five D33 weights, newest first', () => {
    const { weightNumerators, weightDenominator } = reference.rating;
    NCAAM.weights.forEach((weight, index) =>
      near(weight, weightNumerators[index]! / weightDenominator),
    );
    const five = calculateRating(
      reference.rating.fiveGames.fantasyPointsNewestFirst,
      NCAAM.weights,
    );
    near(five.performanceRating, reference.rating.fiveGames.expectedRating);
  });

  it('renormalizes the weights for a shorter history', () => {
    const three = reference.rating.threeGames;
    const result = calculateRating(
      three.fantasyPointsNewestFirst,
      NCAAM.weights,
    );
    result.effectiveWeights.forEach((weight, index) =>
      near(
        weight,
        three.expectedWeightNumerators[index]! /
          three.expectedWeightDenominator,
      ),
    );
    near(result.performanceRating, three.expectedRating);
  });

  it('prices a settled week from five observations', () => {
    const result = calculateWeeklyPrice(
      reference.weekly.input,
      { ...DEFAULT_PRICING, weights: NCAAM.weights },
      reference.weekly.formulaVersion as 'fpm-v2',
    );
    for (const [field, expected] of Object.entries(reference.weekly.expected)) {
      const actual = result[field as keyof typeof reference.weekly.expected];
      if (field.endsWith('Cents')) expect(actual).toBe(expected);
      else near(actual, expected);
    }
  });
});
