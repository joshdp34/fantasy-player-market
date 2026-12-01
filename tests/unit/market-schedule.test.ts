import { expect, it } from 'vitest';
import {
  followingTuesday,
  scheduleExpiry,
  scheduleSchema,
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
