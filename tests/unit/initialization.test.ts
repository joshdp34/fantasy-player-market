import { describe, expect, it } from 'vitest';
import {
  initializeMarket,
  type InitializationPlayer,
} from '../../src/shared/engine/initialization';
import { DEFAULT_SCORING } from '../../src/shared/engine/scoring';

function player(
  playerId: string,
  points: number[],
  position: InitializationPlayer['position'] = 'WR',
): InitializationPlayer {
  return {
    playerId,
    position,
    history: points.map((point, index) => ({
      playerId,
      gameId: `game-${index}`,
      season: 2025,
      seasonType: 'REG',
      kickoffAt: `2025-09-${20 - index}T17:00:00Z`,
      completedAt: `2025-09-${20 - index}T21:00:00Z`,
      gameStatus: 'FINAL',
      participation: 'PLAYED',
      dataComplete: true,
      revisionId: `${playerId}-revision-${index}`,
      importId: 'import-1',
      availableAt: `2025-09-${20 - index}T23:00:00Z`,
      evidenceIds: ['evidence-1'],
      stats: {
        passing_yards: 0,
        passing_touchdowns: 0,
        interceptions: 0,
        rushing_yards: 0,
        rushing_touchdowns: 0,
        receptions: 0,
        receiving_yards: point * 10,
        receiving_touchdowns: 0,
        fumbles_lost: 0,
        two_point_conversions: 0,
      },
    })),
  };
}

const initialize = (eligiblePlayers: InitializationPlayer[]) =>
  initializeMarket({
    snapshotId: 'initial-1',
    asOf: '2025-10-01T00:00:00Z',
    seasons: [2025],
    eligiblePlayers,
  });

describe('initialization cohort', () => {
  it('fits 250 players with three retained observations into D1 snapshot rows', () => {
    const players = Array.from({ length: 250 }, (_, index) =>
      player(`nflverse:00-${String(index).padStart(7, '0')}`, [20, 15, 10]),
    ).map((p) => ({
      ...p,
      history: p.history.map((h, index) => ({
        ...h,
        gameId: `2025_${18 - index}_PIT_NYJ`,
        revisionId: `${'a'.repeat(64)}:00-${p.playerId.slice(-7)}`,
        importId: 'a'.repeat(64),
        evidenceIds: [`${'a'.repeat(64)}:00-${p.playerId.slice(-7)}:evidence`],
      })),
    }));
    const snapshot = initialize(players),
      history = players.flatMap((p) => p.history);
    const bytes = new TextEncoder().encode(
      JSON.stringify({ snapshot, history }),
    ).byteLength;
    expect(bytes).toBeLessThan(1900000);
  });
  it('rates each player before taking the same-position median and excludes rookies', () => {
    const result = initialize([
      player('short', [20, 10]),
      player('veteran', [10, 20, 30]),
      player('rookie', []),
      player('qb', [100], 'QB'),
    ]);
    // WR ratings: 16.25 and 17; their median is 16.625. QB is outside that cohort.
    expect(
      result.positionalMedians.find((entry) => entry.position === 'WR')!
        .performanceRating,
    ).toBe(16.625);
    const rookie = result.prices.find((entry) => entry.playerId === 'rookie')!;
    expect(rookie.performanceRating).toBe(16.625);
    expect(rookie.finalPriceCents).toBe(5988);
    expect(rookie.observations).toEqual([]);
    expect(rookie.fallback).toEqual({
      snapshotId: 'initial-1',
      position: 'WR',
      performanceRating: 16.625,
    });
    expect(
      result.positionalMedians
        .find((entry) => entry.position === 'WR')!
        .cohort.map((member) => member.playerId),
    ).toEqual(['short', 'veteran']);
    expect(
      result.prices.find((entry) => entry.playerId === 'short')!.fallback,
    ).toBeNull();
  });

  it('includes real zero and negative ratings in the cohort', () => {
    const result = initialize([
      player('zero', [0]),
      player('negative', [-10]),
      player('rookie', []),
    ]);
    expect(result.positionalMedians[0]!.performanceRating).toBe(-5);
    expect(
      result.prices.find((entry) => entry.playerId === 'rookie')!
        .finalPriceCents,
    ).toBe(500);
  });

  it('blocks initialization if any represented position has no history', () => {
    expect(() =>
      initialize([player('veteran', [20]), player('rookie-te', [], 'TE')]),
    ).toThrow(/No eligible historical cohort for TE/);
    expect(() => initialize([player('rookie', [])])).toThrow(
      /administrator review/,
    );
    expect(() => initialize([])).toThrow(/player pool/);
  });

  it('rejects duplicate players and unsupported positions', () => {
    expect(() =>
      initialize([player('one', [10]), player('one', [20])]),
    ).toThrow(/Duplicate/);
    expect(() => initialize([player('kicker', [10], 'K' as 'QB')])).toThrow(
      /Unsupported position/,
    );
  });

  it('does not omit cohort players whose data is incomplete', () => {
    const incomplete = player('missing', [10]);
    expect(() =>
      initialize([
        player('valid', [20]),
        {
          ...incomplete,
          history: [{ ...incomplete.history[0]!, dataComplete: false }],
        },
      ]),
    ).toThrow(/Incomplete/);
  });

  it('freezes source provenance and classifications without freezing input objects', () => {
    const input = player('veteran', [20]);
    const result = initialize([input, player('rookie', [])]);
    expect(Object.isFrozen(result.eligiblePool)).toBe(true);
    expect(Object.isFrozen(result.eligiblePool[0])).toBe(true);
    expect(
      Object.isFrozen(
        result.positionalMedians[0]!.cohort[0]!.observations[0]!.evidenceIds,
      ),
    ).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.history)).toBe(false);
    expect(result.scoring).toEqual(DEFAULT_SCORING);
    expect(
      result.positionalMedians[0]!.cohort[0]!.observations[0]!.revisionId,
    ).toBe('veteran-revision-0');
  });

  it('is reproducible when the same pool arrives in another order', () => {
    const members = [
      player('a', [10]),
      player('b', [20]),
      player('rookie', []),
    ];
    expect(initialize(members)).toEqual(initialize([...members].reverse()));
  });
});
