import { describe, expect, it } from 'vitest';
import { medianEntryPrice } from '../../src/shared/engine/entry';

const cohort = (...cents: number[]) =>
  cents.map((priceCents, index) => ({ playerId: `p${index}`, priceCents }));

describe('median entry price (D21)', () => {
  it('uses the middle price of an odd cohort', () => {
    expect(medianEntryPrice(cohort(9000, 1200, 4500)).finalPriceCents).toBe(
      4500,
    );
  });
  it('averages the two central prices of an even cohort', () => {
    expect(medianEntryPrice(cohort(1000, 3000, 2000, 9000))).toMatchObject({
      medianCents: 2500,
      finalPriceCents: 2500,
    });
  });
  it('rounds a half-cent mean up with Math.round, without dollar conversion error', () => {
    // 10.015 * 100 is 1001.4999... in floating point; the cents path is exact.
    expect(medianEntryPrice(cohort(1001, 1002)).finalPriceCents).toBe(1002);
    expect(medianEntryPrice(cohort(4999, 5000)).finalPriceCents).toBe(5000);
  });
  it('orders ties by player ID and reports the sorted cohort', () => {
    expect(
      medianEntryPrice([
        { playerId: 'b', priceCents: 700 },
        { playerId: 'a', priceCents: 700 },
      ]).cohort.map((m) => m.playerId),
    ).toEqual(['a', 'b']);
  });
  it('blocks an empty cohort and invalid prices', () => {
    expect(() => medianEntryPrice([])).toThrow(/No priced players/);
    expect(() => medianEntryPrice(cohort(10.5))).toThrow(/integer cents/);
  });
});
