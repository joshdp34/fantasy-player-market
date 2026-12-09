import { expect, it } from 'vitest';
import { DEFAULT_PRICING } from '../../src/shared/engine/pricing';
import { pointsInRange, pricePath } from '../../src/shared/price-path';

const hour = 3600000;

it('steps the price at each publication and each live trade', () => {
  const points = pricePath(
    [
      { publishedAt: 0, priceCents: 10000 },
      { publishedAt: 100, priceCents: 10300 },
    ],
    [
      {
        formulaVersion: 'fpm-v2',
        pricing: DEFAULT_PRICING,
        openingPriceCents: 10000,
        openingShares: 0,
        // +2, then -1, then -1 back to the opening price.
        trades: [
          [10, 2],
          [20, -1],
          [30, -1],
        ],
      },
      {
        formulaVersion: 'fpm-v1',
        pricing: DEFAULT_PRICING,
        openingPriceCents: 10300,
        openingShares: 0,
        trades: [[110, 5]],
      },
    ],
  );
  expect(points).toEqual([
    { t: 0, priceCents: 10000 },
    { t: 10, priceCents: 10020 },
    { t: 20, priceCents: 10010 },
    { t: 30, priceCents: 10000 },
    { t: 100, priceCents: 10300 },
  ]);
});

it('drops events that leave the price unchanged', () => {
  expect(
    pricePath(
      [
        { publishedAt: 0, priceCents: 10000 },
        { publishedAt: 50, priceCents: 10000 },
      ],
      [],
    ),
  ).toEqual([{ t: 0, priceCents: 10000 }]);
});

it('starts a range at the price in effect and ends it at now', () => {
  const now = 100 * hour;
  const points = [
    { t: 0, priceCents: 5000 },
    { t: 90 * hour, priceCents: 5100 },
  ];
  expect(pointsInRange(points, 'day', now)).toEqual([
    { t: 76 * hour, priceCents: 5000 },
    { t: 90 * hour, priceCents: 5100 },
    { t: now, priceCents: 5100 },
  ]);
  // All time starts at the first price, and a week cannot reach before it.
  expect(pointsInRange(points, 'week', now)).toEqual(
    pointsInRange(points, 'all', now),
  );
  expect(pointsInRange(points, 'all', now)[0]).toEqual({
    t: 0,
    priceCents: 5000,
  });
  expect(pointsInRange([], 'all', now)).toEqual([]);
});
