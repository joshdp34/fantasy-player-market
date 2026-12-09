import { describe, expect, it } from 'vitest';
import {
  NCAAM,
  NFL,
  sportForLeague,
  sportForScoring,
} from '../../src/shared/sports';
import {
  DEFAULT_SCORING,
  scoreStats,
  validateScoring,
} from '../../src/shared/engine/scoring';
import {
  calculateRating,
  DEFAULT_PRICING,
  MAX_WEIGHTS,
  validateWeights,
} from '../../src/shared/engine/pricing';
import {
  selectObservations,
  type GameHistoryEntry,
} from '../../src/shared/engine/history';
import {
  initializeMarket,
  type InitializationPlayer,
} from '../../src/shared/engine/initialization';

const basketballPricing = { ...DEFAULT_PRICING, weights: NCAAM.weights };
const line = (points: number) => ({
  points,
  rebounds: 0,
  assists: 0,
  steals: 0,
  blocks: 0,
  turnovers: 0,
});

function game(playerId: string, day: number, points: number): GameHistoryEntry {
  const date = `2026-12-${String(day).padStart(2, '0')}`;
  return {
    playerId,
    gameId: `game-${day}`,
    season: 2027,
    seasonType: 'REG',
    kickoffAt: `${date}T19:00:00Z`,
    completedAt: `${date}T21:00:00Z`,
    gameStatus: 'FINAL',
    participation: 'PLAYED',
    dataComplete: true,
    revisionId: `${playerId}-revision-${day}`,
    importId: `import-${day}`,
    availableAt: `${date}T23:00:00Z`,
    evidenceIds: [`evidence-${day}`],
    stats: line(points),
  };
}

const player = (
  playerId: string,
  position: string,
  points: number[],
): InitializationPlayer => ({
  playerId,
  position,
  // points are newest first; day 20 is the newest game.
  history: points.map((value, index) => game(playerId, 20 - index, value)),
});

describe('sport definitions', () => {
  it('keeps the NFL definition equal to the existing defaults', () => {
    expect(NFL.scoring).toEqual(DEFAULT_SCORING);
    expect(NFL.weights).toEqual(DEFAULT_PRICING.weights);
    expect(sportForLeague('NFL')).toBe(NFL);
    expect(sportForLeague('NCAAM')).toBe(NCAAM);
    expect(() => sportForLeague('NHL')).toThrow(RangeError);
  });

  it('uses D33 Yahoo scoring, G/F/C positions and five weights', () => {
    expect(NCAAM.positions).toEqual(['G', 'F', 'C']);
    expect(NCAAM.scoring).toEqual({
      points: 1,
      rebounds: 1.2,
      assists: 1.5,
      steals: 3,
      blocks: 3,
      turnovers: -1,
    });
    expect(NCAAM.weights).toHaveLength(5);
    expect(NCAAM.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(() => validateWeights(NCAAM.weights)).not.toThrow();
  });

  it('identifies the sport from the scoring keys', () => {
    expect(sportForScoring(DEFAULT_SCORING)).toBe(NFL);
    expect(sportForScoring(NCAAM.scoring)).toBe(NCAAM);
    const mixed = { ...NCAAM.scoring, receptions: 1 };
    expect(sportForScoring(mixed)).toBeNull();
    expect(() => validateScoring(mixed)).toThrow(/supported statistics/);
    const partial = Object.fromEntries(
      Object.entries(NCAAM.scoring).filter(([name]) => name !== 'turnovers'),
    );
    expect(sportForScoring(partial)).toBeNull();
  });
});

describe('basketball scoring', () => {
  it('scores a box score line with Yahoo values', () => {
    const result = scoreStats(
      {
        points: 20,
        rebounds: 8,
        assists: 4,
        steals: 2,
        blocks: 1,
        turnovers: 3,
      },
      NCAAM.scoring,
    );
    expect(result.fantasyPoints).toBeCloseTo(41.6, 10);
    expect(result.contributions).toMatchObject({
      rebounds: 9.6,
      turnovers: -3,
    });
  });

  it('rejects negative or fractional counts', () => {
    expect(() =>
      scoreStats({ ...line(10), rebounds: -1 }, NCAAM.scoring),
    ).toThrow();
    expect(() =>
      scoreStats({ ...line(10), assists: 1.5 }, NCAAM.scoring),
    ).toThrow();
    expect(() => scoreStats(line(10), DEFAULT_SCORING)).toThrow();
  });
});

describe('five-game rating', () => {
  it('uses the reference weights for a full window', () => {
    const rating = calculateRating([30, 20, 10, 40, 0], NCAAM.weights);
    expect(rating.performanceRating).toBeCloseTo(340 / 15, 10);
    expect(rating.effectiveWeights).toEqual([...NCAAM.weights]);
  });

  it('renormalizes a short history', () => {
    const rating = calculateRating([30, 20], NCAAM.weights);
    expect(rating.performanceRating).toBeCloseTo(230 / 9, 10);
    expect(rating.effectiveWeights[0]).toBeCloseTo(5 / 9, 12);
    expect(rating.effectiveWeights[1]).toBeCloseTo(4 / 9, 12);
  });

  it('rejects more observations than weights', () => {
    expect(() => calculateRating([1, 2, 3, 4, 5, 6], NCAAM.weights)).toThrow();
    expect(() => calculateRating([1, 2, 3, 4], NFL.weights)).toThrow();
    expect(() =>
      validateWeights(Array.from({ length: MAX_WEIGHTS + 1 }, () => 0.01)),
    ).toThrow();
  });

  it('selects the five newest games', () => {
    const history = [1, 2, 3, 4, 5, 6, 7].map((day) => game('p', day, day));
    const observations = selectObservations(
      history,
      { playerId: 'p', seasons: [2027], asOf: '2026-12-31T00:00:00Z' },
      NCAAM.scoring,
      NCAAM.weights.length,
    );
    expect(observations.map((o) => o.fantasyPoints)).toEqual([7, 6, 5, 4, 3]);
  });
});

describe('basketball initialization', () => {
  const initialize = (players: InitializationPlayer[]) =>
    initializeMarket(
      {
        snapshotId: 'ncaam-initial',
        asOf: '2026-12-31T00:00:00Z',
        seasons: [2027],
        eligiblePlayers: players,
      },
      basketballPricing,
      NCAAM.scoring,
    );

  it('accepts G, F and C and takes positional medians', () => {
    const snapshot = initialize([
      player('g1', 'G', [10, 10, 10, 10, 10]),
      player('g2', 'G', [30, 30, 30, 30, 30]),
      player('g3', 'G', [20, 20, 20, 20, 20, 20]),
      player('g4', 'G', []),
      player('f1', 'F', [15]),
      player('c1', 'C', [25, 25]),
    ]);
    const medians = Object.fromEntries(
      snapshot.positionalMedians.map((m) => [m.position, m.performanceRating]),
    );
    expect(medians.G).toBeCloseTo(20, 10);
    expect(medians.F).toBeCloseTo(15, 10);
    expect(medians.C).toBeCloseTo(25, 10);
    const g3 = snapshot.prices.find((p) => p.playerId === 'g3')!;
    expect(g3.observations).toHaveLength(5);
    const g4 = snapshot.prices.find((p) => p.playerId === 'g4')!;
    expect(g4.observations).toHaveLength(0);
    expect(g4.performanceRating).toBeCloseTo(20, 10);
  });

  it('rejects an NFL position', () => {
    expect(() =>
      initialize([player('g1', 'G', [10]), player('q1', 'QB', [10])]),
    ).toThrow(/Unsupported position/);
  });
});
