import { describe, expect, it } from 'vitest';
import {
  hooprAppearanceSchema,
  hooprHistory,
  hooprReadinessIssues,
  hooprRecordSchema,
  validateHooprDataset,
  type HooprRecord,
} from '../../src/shared/hoopr-contract';
import {
  chicagoDate,
  isMonday,
  scoringWeek,
} from '../../src/shared/scoring-week';
import { selectObservations } from '../../src/shared/engine/history';
import { NCAAM } from '../../src/shared/sports';
import {
  GAMES,
  WEEK_ONE,
  hooprFixture,
  hooprRecords,
} from '../helpers/hoopr-fixture';
import {
  ncaamScheduleSchema,
  nflScheduleSchema,
} from '../../src/worker/settlement/schedule';

type Appearance = HooprRecord['games'][number];
const appearance = (overrides: Partial<Appearance>) =>
  hooprAppearanceSchema.safeParse({
    ...hooprRecords()[0]!.games[0]!,
    ...overrides,
  }).success;

describe('scoring weeks', () => {
  it('runs Monday through Sunday in Chicago', () => {
    expect(isMonday(WEEK_ONE)).toBe(true);
    expect(isMonday('2026-11-03')).toBe(false);
    expect(isMonday('2026-02-30')).toBe(false);
    // Sunday 10 p.m. in Chicago is Monday 04:00 UTC.
    expect(chicagoDate('2026-12-14T04:00:00Z')).toBe('2026-12-13');
    expect(scoringWeek('2026-12-14T04:00:00Z', WEEK_ONE)).toBe(6);
    expect(scoringWeek('2026-12-14T06:00:00Z', WEEK_ONE)).toBe(7);
    expect(scoringWeek('2026-11-02T06:00:00Z', WEEK_ONE)).toBe(1);
    expect(scoringWeek('2026-11-01T23:00:00Z', WEEK_ONE)).toBe(0);
    // Daylight saving time ends November 1, 2026.
    expect(scoringWeek('2026-11-09T05:30:00Z', WEEK_ONE)).toBe(1);
    expect(scoringWeek('2026-11-09T06:00:00Z', WEEK_ONE)).toBe(2);
  });
});

describe('basketball participation', () => {
  it('accepts the D33 participation rules', () => {
    for (const record of hooprRecords())
      expect(hooprRecordSchema.safeParse(record).success).toBe(true);
  });

  it('requires minutes and statistics for a player who played', () => {
    // D33 item 9: zero minutes with a recorded statistic is a played game.
    expect(appearance({ minutes: 0 })).toBe(true);
    expect(
      appearance({
        minutes: 0,
        stats: {
          points: 0,
          rebounds: 0,
          assists: 0,
          steals: 0,
          blocks: 0,
          turnovers: 0,
        },
      }),
    ).toBe(false);
    expect(appearance({ minutes: null })).toBe(false);
    expect(appearance({ didNotPlay: true })).toBe(false);
    expect(appearance({ stats: null })).toBe(false);
    expect(
      appearance({
        stats: { ...hooprRecords()[0]!.games[0]!.stats!, points: 1.5 },
      }),
    ).toBe(false);
    expect(
      appearance({ evidence: { kind: 'SCHEDULE', detail: 'Schedule' } }),
    ).toBe(false);
  });

  it('separates did not play, absent and unplayed games', () => {
    const dnp = { participation: 'DID_NOT_PLAY' as const, stats: null };
    expect(appearance({ ...dnp, minutes: 0 })).toBe(true);
    expect(appearance({ ...dnp, minutes: null, didNotPlay: true })).toBe(true);
    expect(appearance({ ...dnp, minutes: 4 })).toBe(false);
    expect(
      appearance({
        ...dnp,
        minutes: 0,
        stats: { ...hooprRecords()[0]!.games[1]!.stats!, points: 2 },
      }),
    ).toBe(false);
    const absent = {
      participation: 'ABSENT' as const,
      stats: null,
      minutes: null,
    };
    expect(appearance(absent)).toBe(true);
    expect(appearance({ ...absent, minutes: 0 })).toBe(false);
    expect(
      appearance({
        ...absent,
        game: { ...GAMES.monday, status: 'SCHEDULED', finalObservedAt: null },
      }),
    ).toBe(false);
    const unplayed = {
      participation: 'GAME_NOT_PLAYED' as const,
      stats: null,
      minutes: null,
      evidence: { kind: 'SCHEDULE' as const, detail: 'Postponed' },
    };
    expect(
      appearance({
        ...unplayed,
        game: { ...GAMES.monday, status: 'POSTPONED', finalObservedAt: null },
      }),
    ).toBe(true);
    expect(appearance(unplayed)).toBe(false);
    // D33 item 10: after the season, a game that never finished is unplayed.
    const ended = {
      ...unplayed,
      evidence: { kind: 'SEASON_ENDED' as const, detail: 'Season ended' },
    };
    const unfinished = {
      ...GAMES.monday,
      status: 'SCHEDULED' as const,
      finalObservedAt: null,
    };
    expect(appearance({ ...ended, game: unfinished })).toBe(true);
    expect(appearance(ended)).toBe(false);
    expect(
      appearance({ ...ended, game: { ...unfinished, status: 'POSTPONED' } }),
    ).toBe(false);
    expect(
      appearance({
        participation: 'UNKNOWN',
        stats: null,
        minutes: null,
        evidence: { kind: 'UNRESOLVED', detail: 'Box score missing' },
      }),
    ).toBe(true);
    expect(
      appearance({
        participation: 'PLAYED',
        evidence: { kind: 'MANUAL', detail: 'Reviewed' },
      }),
    ).toBe(false);
  });
});

describe('basketball weekly dataset', () => {
  it('requires every team game for each player', async () => {
    const { manifest } = await hooprFixture();
    expect(() => validateHooprDataset(manifest, hooprRecords())).not.toThrow();
    const missing = hooprRecords();
    missing[0]!.games.pop();
    expect(() => validateHooprDataset(manifest, missing)).toThrow(/team games/);
    const idle = hooprRecords();
    idle[3]!.player.team = '1';
    expect(() => validateHooprDataset(manifest, idle)).toThrow(/team games/);
    const duplicate = [...hooprRecords(), hooprRecords()[0]!];
    expect(() => validateHooprDataset(manifest, duplicate)).toThrow(
      /Duplicate/,
    );
    // A game cannot end with its season within a day of retrieval.
    const ended = hooprRecords();
    ended[0]!.games[0] = {
      ...ended[0]!.games[0]!,
      game: { ...GAMES.monday, status: 'UNKNOWN', finalObservedAt: null },
      participation: 'GAME_NOT_PLAYED',
      minutes: null,
      didNotPlay: false,
      stats: null,
      evidence: { kind: 'SEASON_ENDED', detail: 'Season ended' },
    };
    for (const record of ended)
      record.games = record.games.map((row) =>
        row.game.id === GAMES.monday.id ? ended[0]!.games[0]! : row,
      );
    expect(() => validateHooprDataset(manifest, ended)).not.toThrow();
    expect(hooprReadinessIssues(ended)).toEqual([]);
    expect(() =>
      validateHooprDataset(
        { ...manifest, retrievedAt: '2026-12-08T12:00:00Z' },
        ended,
      ),
    ).toThrow(/recent game/);
    const wrongWeek = hooprRecords();
    wrongWeek[0]!.games[0]!.game = { ...GAMES.monday, week: 5 };
    expect(() => validateHooprDataset(manifest, wrongWeek)).toThrow(/scope/);
  });

  it('builds history from regular-season box score rows only', async () => {
    const { manifest } = await hooprFixture();
    const history = hooprHistory('import-1', manifest, hooprRecords());
    expect(history.map((h) => [h.playerId, h.gameId, h.participation])).toEqual(
      [
        ['espn:100', 'espn:401', 'PLAYED'],
        ['espn:100', 'espn:402', 'DID_NOT_PLAY'],
        ['espn:300', 'espn:402', 'PLAYED'],
      ],
    );
    const observations = selectObservations(
      history.filter((h) => h.playerId === 'espn:100'),
      { playerId: 'espn:100', seasons: [2027], asOf: '2026-12-15T00:00:00Z' },
      NCAAM.scoring,
      NCAAM.weights.length,
    );
    expect(observations.map((o) => o.fantasyPoints)).toEqual([0, 41.6]);
    expect(hooprReadinessIssues(hooprRecords())).toEqual([]);
  });

  it('blocks only unresolved regular-season games', () => {
    const records = hooprRecords();
    records[0]!.games[0] = {
      ...records[0]!.games[0]!,
      participation: 'UNKNOWN',
      stats: null,
      evidence: { kind: 'UNRESOLVED', detail: 'Box score missing' },
    };
    records[2]!.games[1] = {
      ...records[2]!.games[1]!,
      participation: 'UNKNOWN',
      evidence: { kind: 'UNRESOLVED', detail: 'Box score missing' },
    };
    expect(hooprReadinessIssues(records)).toEqual([
      {
        playerId: '100',
        gameId: '401',
        message: 'Participation needs game-specific evidence',
      },
    ]);
  });
});

describe('schedules by league', () => {
  const ncaam = {
    league: 'NCAAM',
    season: 2027,
    retrievedAt: '2026-12-01T12:00:00Z',
    source: 'https://example.test/schedule',
    complete: true,
    weekOneStartsOn: WEEK_ONE,
    games: [
      {
        id: '401',
        week: 6,
        kind: 'REGULAR',
        homeTeam: '1',
        awayTeam: '2',
        kickoffAt: GAMES.monday.kickoffAt,
        status: 'SCHEDULED',
      },
      {
        id: '404',
        week: 6,
        kind: 'REGULAR',
        homeTeam: '1',
        awayTeam: '3',
        kickoffAt: GAMES.saturday.kickoffAt,
        status: 'SCHEDULED',
      },
      {
        id: '405',
        week: 7,
        kind: 'REGULAR',
        homeTeam: '2',
        awayTeam: '3',
        kickoffAt: null,
        status: 'POSTPONED',
      },
    ],
  };
  it('allows several basketball games per team in a week', () => {
    expect(ncaamScheduleSchema.safeParse(ncaam).success).toBe(true);
    expect(
      ncaamScheduleSchema.safeParse({ ...ncaam, weekOneStartsOn: '2026-11-03' })
        .success,
    ).toBe(false);
    expect(
      ncaamScheduleSchema.safeParse({
        ...ncaam,
        games: [{ ...ncaam.games[0]!, week: 7 }],
      }).success,
    ).toBe(false);
    // The same games break the NFL rule of one game per team per week.
    expect(
      nflScheduleSchema.safeParse({
        league: 'NFL',
        season: ncaam.season,
        retrievedAt: ncaam.retrievedAt,
        source: ncaam.source,
        complete: true,
        games: ncaam.games.map((g) => ({
          id: g.id,
          week: g.week,
          homeTeam: g.homeTeam,
          awayTeam: g.awayTeam,
          kickoffAt: g.kickoffAt,
          status: g.status,
        })),
      }).success,
    ).toBe(false);
  });
});
