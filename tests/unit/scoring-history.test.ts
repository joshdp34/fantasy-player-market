import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORING,
  scoreStats,
  type RawStats,
} from '../../src/shared/engine/scoring';
import {
  rateObservations,
  selectObservations,
  type GameHistoryEntry,
} from '../../src/shared/engine/history';

const zero: RawStats = {
  passing_yards: 0,
  passing_touchdowns: 0,
  interceptions: 0,
  rushing_yards: 0,
  rushing_touchdowns: 0,
  receptions: 0,
  receiving_yards: 0,
  receiving_touchdowns: 0,
  fumbles_lost: 0,
  two_point_conversions: 0,
};

const scope = {
  playerId: 'player-1',
  seasons: [2025],
  asOf: '2025-10-01T00:00:00Z',
};
function game(
  day: number,
  overrides: Partial<GameHistoryEntry> = {},
): GameHistoryEntry {
  const date = `2025-09-${String(day).padStart(2, '0')}`;
  return {
    playerId: scope.playerId,
    gameId: `game-${day}`,
    season: 2025,
    seasonType: 'REG',
    kickoffAt: `${date}T17:00:00Z`,
    completedAt: `${date}T21:00:00Z`,
    gameStatus: 'FINAL',
    participation: 'PLAYED',
    dataComplete: true,
    revisionId: `revision-${day}`,
    importId: `import-${day}`,
    availableAt: `${date}T23:00:00Z`,
    evidenceIds: [`evidence-${day}`],
    stats: { ...zero, receiving_yards: day * 10 },
    ...overrides,
  };
}

describe('raw scoring', () => {
  it('adds a zero observation for confirmed active-but-unused participation', () => {
    const observations = selectObservations(
      [game(7, { participation: 'DID_NOT_PLAY', stats: null })],
      scope,
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      fantasyPoints: 0,
      participation: 'DID_NOT_PLAY',
    });
  });
  it('scores all supported fields and returns their contributions', () => {
    const result = scoreStats({
      passing_yards: 250,
      passing_touchdowns: 2,
      interceptions: 1,
      rushing_yards: 30,
      rushing_touchdowns: 1,
      receptions: 4,
      receiving_yards: 50,
      receiving_touchdowns: 1,
      fumbles_lost: 1,
      two_point_conversions: 2,
    });
    expect(result.fantasyPoints).toBe(40);
    expect(result.contributions.passing_yards).toBe(10);
    expect(result.contributions.two_point_conversions).toBe(4);
    expect(result.scoring).toEqual(DEFAULT_SCORING);
  });

  it('accepts negative yards, negative points and explicit zero', () => {
    expect(
      scoreStats({
        ...zero,
        rushing_yards: -10,
        interceptions: 2,
        fumbles_lost: 1,
      }).fantasyPoints,
    ).toBe(-7);
    expect(scoreStats(zero).fantasyPoints).toBe(0);
  });

  it.each([null, undefined, NaN, Infinity])(
    'rejects missing/nonfinite statistics: %s',
    (value) => {
      expect(() =>
        scoreStats({ ...zero, receptions: value } as unknown as RawStats),
      ).toThrow();
    },
  );

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid event counts: %s',
    (value) => {
      expect(() => scoreStats({ ...zero, receptions: value })).toThrow();
    },
  );

  it('uses the supplied scoring snapshot and validates it', () => {
    expect(
      scoreStats(
        { ...zero, receptions: 4 },
        { ...DEFAULT_SCORING, receptions: 1 },
      ).fantasyPoints,
    ).toBe(4);
    expect(() =>
      scoreStats(zero, { ...DEFAULT_SCORING, receptions: NaN }),
    ).toThrow();
    expect(() =>
      scoreStats(zero, {
        ...DEFAULT_SCORING,
        bonus: 1,
      } as typeof DEFAULT_SCORING),
    ).toThrow();
  });
});

describe('eligible history', () => {
  it('selects the newest three games without treating a bye as zero', () => {
    const input = [
      game(1),
      game(8),
      game(29, { gameStatus: 'BYE' }),
      game(15),
      game(22),
    ];
    const selected = selectObservations(input, scope);
    expect(selected.map((entry) => entry.gameId)).toEqual([
      'game-22',
      'game-15',
      'game-8',
    ]);
    expect(input[0]!.gameId).toBe('game-1');
    const result = rateObservations(selected);
    expect(result.performanceRating).toBeCloseTo(17.1, 12);
    expect(result.observations[0]).toMatchObject({
      revisionId: 'revision-22',
      importId: 'import-22',
      effectiveWeight: 0.5,
    });
  });

  it('includes confirmed inactive games and participated zero games', () => {
    const selected = selectObservations(
      [
        game(1),
        game(8, { participation: 'INACTIVE', stats: null }),
        game(15, { stats: zero }),
      ],
      scope,
    );
    expect(selected.map((entry) => entry.fantasyPoints)).toEqual([0, 0, 1]);
    expect(selected[1]!.contributions).toBeNull();
    expect(rateObservations(selected).performanceRating).toBe(0.2);
  });

  it('uses actual partial-game statistics without an injury adjustment', () => {
    const selected = selectObservations(
      [game(1, { stats: { ...zero, rushing_yards: 12 } })],
      scope,
    );
    expect(selected[0]!.fantasyPoints).toBeCloseTo(1.2, 12);
  });

  it('filters the explicit regular season and excludes games at/after the cutoff', () => {
    const selected = selectObservations(
      [
        game(1, { season: 2024 }),
        game(8, { seasonType: 'PRE' }),
        game(15, { seasonType: 'POST' }),
        game(22),
        game(29, { completedAt: scope.asOf }),
        game(30, { kickoffAt: scope.asOf, gameStatus: 'PENDING', stats: null }),
      ],
      scope,
    );
    expect(selected.map((entry) => entry.gameId)).toEqual(['game-22']);
    expect(
      selectObservations([game(1, { season: 2024 })], {
        ...scope,
        seasons: [2024],
      }),
    ).toHaveLength(1);
  });

  it.each([
    { stats: null },
    { dataComplete: false },
    { participation: 'UNKNOWN' },
    { participation: 'DID_NOT_PLAY' },
    { evidenceIds: [] },
    { evidenceIds: [''] },
    { gameStatus: 'PENDING' },
    { gameStatus: 'CANCELLED' },
    { completedAt: null },
    { revisionId: '' },
    { importId: '' },
    { availableAt: '2025-10-02T00:00:00Z' },
    { availableAt: scope.asOf },
    { completedAt: '2025-08-01T00:00:00Z' },
    { participation: 'INACTIVE', stats: { ...zero, receptions: 1 } },
  ] satisfies Partial<GameHistoryEntry>[])(
    'blocks incomplete or unresolved input %j',
    (override) => {
      expect(() => selectObservations([game(1, override)], scope)).toThrow();
    },
  );

  it('rejects mixed identities and duplicate game revisions', () => {
    expect(() =>
      selectObservations([game(1, { playerId: 'other-player' })], scope),
    ).toThrow(/another player/);
    expect(() =>
      selectObservations(
        [game(1), game(1, { revisionId: 'correction' })],
        scope,
      ),
    ).toThrow(/Duplicate game/);
  });

  it('requires timestamps with time zones', () => {
    expect(() =>
      selectObservations([], { ...scope, asOf: '2025-10-01T00:00:00' }),
    ).toThrow(/time zone/);
  });

  it('keeps a scored snapshot independent of later source changes', () => {
    const original = game(1);
    const selected = selectObservations([original], scope);
    const correction = game(1, {
      revisionId: 'correction',
      stats: { ...zero, receiving_yards: 100 },
    });
    expect(selectObservations([correction], scope)[0]!.fantasyPoints).toBe(10);
    expect(selected[0]!.fantasyPoints).toBe(1);
    expect(selected[0]!.revisionId).toBe('revision-1');
    expect(selected[0]!.evidenceIds).not.toBe(original.evidenceIds);
  });

  it('returns no invented games for empty rookie history', () => {
    expect(selectObservations([], scope)).toEqual([]);
    expect(() => rateObservations([])).toThrow(/fallback/);
  });
});
