import { expect, it } from 'vitest';
import {
  followingTuesday,
  lastRegularWeek,
  publicationTime,
  scheduleExpiry,
  scheduleSchema,
  weekLocks,
  weekSchedule,
  type Schedule,
} from '../../src/worker/settlement/schedule';
it('uses Chicago midnight across both daylight saving transitions', () => {
  for (const [kickoff, tuesday] of [
    ['2026-09-10T00:20:00Z', '2026-09-15T05:00:00Z'],
    ['2026-10-30T00:20:00Z', '2026-11-03T06:00:00Z'],
    ['2026-03-06T01:20:00Z', '2026-03-10T05:00:00Z'],
  ])
    expect(new Date(followingTuesday(Date.parse(kickoff!))).toISOString()).toBe(
      new Date(tuesday!).toISOString(),
    );
});
it('shortens freshness near kickoff and rejects duplicate team assignments', () => {
  const data: Schedule = {
    season: 2026,
    retrievedAt: '2026-09-10T20:00:00Z',
    source: 'https://example.test',
    complete: true,
    games: [
      {
        id: 'g1',
        week: 1,
        homeTeam: 'KC',
        awayTeam: 'BUF',
        kickoffAt: '2026-09-11T00:20:00Z',
        status: 'SCHEDULED',
      },
    ],
  };
  expect(scheduleExpiry(data, Date.parse(data.games[0]!.kickoffAt!))).toBe(
    Date.parse('2026-09-10T20:30:00Z'),
  );
  expect(weekSchedule(data, 1).cutoff).toBe(Date.parse('2026-09-11T00:20:00Z'));
  expect(
    scheduleSchema.safeParse({
      ...data,
      games: [...data.games, { ...data.games[0], id: 'g2' }],
    }).success,
  ).toBe(false);
});

it('sets basketball weeks from timed regular-season games only (D33)', () => {
  const game = (
    id: string,
    week: number,
    kickoffAt: string | null,
    kind: 'REGULAR' | 'CONFERENCE_TOURNAMENT' | 'POSTSEASON' = 'REGULAR',
    status: Schedule['games'][number]['status'] = 'SCHEDULED',
  ) => ({
    id,
    week,
    kind,
    homeTeam: `h${id}`,
    awayTeam: `a${id}`,
    kickoffAt,
    status,
  });
  const data = scheduleSchema.parse({
    league: 'NCAAM',
    season: 2026,
    retrievedAt: '2025-12-01T12:00:00Z',
    source: 'https://example.test',
    complete: true,
    weekOneStartsOn: '2025-11-03',
    games: [
      // Week 5 runs from Monday, December 1 in America/Chicago.
      game('1', 5, '2025-12-01T19:00:00Z', 'REGULAR', 'POSTPONED'),
      game('2', 5, null),
      game('3', 5, '2025-12-02T01:00:00Z'),
      game('4', 5, '2025-12-03T01:00:00Z'),
      game('5', 6, '2025-12-09T01:00:00Z'),
      game('6', 7, '2025-12-16T01:00:00Z', 'CONFERENCE_TOURNAMENT'),
    ],
  }) as Schedule;
  const week = weekSchedule(data, 5);
  expect(week.games.map((g) => g.id)).toEqual(['3', '4']);
  expect(week.cutoff).toBe(Date.parse('2025-12-02T01:00:00Z'));
  expect(lastRegularWeek(data)).toBe(6);
  expect(() => weekSchedule(data, 7)).toThrow();
  // Publication waits for no Tuesday, and a snapshot lasts 36 hours.
  expect(publicationTime(data, week.cutoff)).toBe(week.cutoff);
  expect(scheduleExpiry(data, week.cutoff)).toBe(
    Date.parse('2025-12-03T00:00:00Z'),
  );
});

it('locks each team at its first game and closes the week at the last (D35)', () => {
  const game = (
    id: string,
    homeTeam: string,
    awayTeam: string,
    kickoffAt: string | null,
    status: Schedule['games'][number]['status'] = 'SCHEDULED',
  ) => ({ id, week: 14, homeTeam, awayTeam, kickoffAt, status });
  const nfl: Schedule = {
    season: 2026,
    retrievedAt: '2026-12-10T12:00:00Z',
    source: 'https://example.test',
    complete: true,
    games: [
      game('thu', 'KC', 'BUF', '2026-12-11T01:15:00Z', 'FINAL'),
      game('sun', 'DAL', 'NYG', '2026-12-13T18:00:00Z'),
      game('mon', 'SF', 'SEA', '2026-12-15T01:15:00Z'),
      game('ppd', 'MIA', 'NYJ', '2026-12-13T18:00:00Z', 'POSTPONED'),
    ],
  };
  const now = Date.parse('2026-12-12T12:00:00Z');
  const locks = weekLocks(nfl, 14, now);
  expect(locks.teams).toEqual({
    KC: Date.parse('2026-12-11T01:15:00Z'),
    BUF: Date.parse('2026-12-11T01:15:00Z'),
    DAL: Date.parse('2026-12-13T18:00:00Z'),
    NYG: Date.parse('2026-12-13T18:00:00Z'),
    SF: Date.parse('2026-12-15T01:15:00Z'),
    SEA: Date.parse('2026-12-15T01:15:00Z'),
    // An NFL game without a confirmed time locks its teams at once.
    MIA: now,
    NYJ: now,
  });
  expect(locks.closesAt).toBe(Date.parse('2026-12-15T01:15:00Z'));
  expect(locks.nextLock).toBe(Date.parse('2026-12-13T18:00:00Z'));
  expect(() => weekLocks(nfl, 15, now)).toThrow(/no scheduled games/);

  // Basketball: several games per team; postponed and tournament games set no lock.
  const ncaam = scheduleSchema.parse({
    league: 'NCAAM',
    season: 2027,
    retrievedAt: '2026-12-14T12:00:00Z',
    source: 'https://example.test',
    complete: true,
    weekOneStartsOn: '2026-10-26',
    games: [
      {
        ...game('a', '1', '2', '2026-12-14T16:00:00Z'),
        week: 8,
        kind: 'REGULAR',
      },
      {
        ...game('b', '1', '3', '2026-12-17T01:00:00Z'),
        week: 8,
        kind: 'REGULAR',
      },
      {
        ...game('c', '4', '5', '2026-12-16T01:00:00Z', 'POSTPONED'),
        week: 8,
        kind: 'REGULAR',
      },
      {
        ...game('d', '4', '6', '2026-12-20T20:00:00Z'),
        week: 8,
        kind: 'REGULAR',
      },
    ],
  }) as Schedule;
  const hoops = weekLocks(ncaam, 8, now);
  expect(hoops.teams).toEqual({
    '1': Date.parse('2026-12-14T16:00:00Z'),
    '2': Date.parse('2026-12-14T16:00:00Z'),
    '3': Date.parse('2026-12-17T01:00:00Z'),
    '4': Date.parse('2026-12-20T20:00:00Z'),
    '6': Date.parse('2026-12-20T20:00:00Z'),
  });
  expect(hoops.closesAt).toBe(Date.parse('2026-12-20T20:00:00Z'));
});
