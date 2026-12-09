import { expect, it } from 'vitest';
import { selectMovers, type TickerPrice } from '../../src/shared/ticker';

const price = (
  playerId: string,
  position: string,
  priceCents: number,
  previousCents: number | null,
): TickerPrice => ({
  playerId,
  name: playerId,
  position,
  team: 'CHI',
  priceCents,
  previousCents,
});

it('orders positions and keeps the biggest moves in either direction', () => {
  const prices = [
    price('te1', 'TE', 1100, 1000),
    price('qb-up', 'QB', 1050, 1000),
    price('qb-down', 'QB', 800, 1000),
    price('qb-flat', 'QB', 1000, 1000),
    price('qb-new', 'QB', 1200, null),
    price('k1', 'K', 990, 1000),
    price('rb1', 'RB', 1010, 1000),
  ];
  const result = selectMovers(prices);
  expect(result.map((p) => p.position)).toEqual(['QB', 'RB', 'TE', 'K']);
  expect(result[0]!.movers).toEqual([
    expect.objectContaining({ playerId: 'qb-down', changePercent: -20 }),
    expect.objectContaining({ playerId: 'qb-up', changePercent: 5 }),
  ]);
});

it('keeps at most twenty players per position', () => {
  const prices = Array.from({ length: 30 }, (_, i) =>
    price(`wr${i}`, 'WR', 1000 + i + 1, 1000),
  );
  const [wr] = selectMovers(prices);
  expect(wr!.movers).toHaveLength(20);
  expect(wr!.movers[0]!.playerId).toBe('wr29');
  expect(wr!.movers[19]!.playerId).toBe('wr10');
});
