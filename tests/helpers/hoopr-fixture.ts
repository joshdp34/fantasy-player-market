import {
  hooprManifestSchema,
  type HooprRecord,
} from '../../src/shared/hoopr-contract';
import { sha256 } from '../../src/worker/imports/service';

/** Fictional teams and players for week 6 of the 2026-27 season (season 2027). */
export const WEEK_ONE = '2026-11-02';
const espn = 'https://www.espn.com/mens-college-basketball/game/_/gameId/';
type Game = HooprRecord['games'][number]['game'];
const game = (
  id: string,
  homeTeam: string,
  awayTeam: string,
  kickoffAt: string,
  kind: Game['kind'] = 'REGULAR',
): Game => ({
  id,
  season: 2027,
  week: 6,
  kind,
  homeTeam,
  awayTeam,
  kickoffAt,
  status: 'FINAL',
  finalObservedAt: new Date(Date.parse(kickoffAt) + 3 * 3600000)
    .toISOString()
    .replace('.000Z', 'Z'),
  reference: `${espn}${id}`,
});
// Monday 7 p.m., Saturday 2 p.m. and Sunday 10 p.m. in Chicago.
export const GAMES = {
  monday: game('401', '1', '2', '2026-12-08T01:00:00Z'),
  saturday: game('402', '1', '3', '2026-12-12T20:00:00Z'),
  tournament: game(
    '403',
    '2',
    '3',
    '2026-12-14T04:00:00Z',
    'CONFERENCE_TOURNAMENT',
  ),
};
const box = { kind: 'BOX_SCORE' as const, detail: 'ESPN box score' };
const line = (points: number, extra: Partial<Record<string, number>> = {}) => ({
  points,
  rebounds: 0,
  assists: 0,
  steals: 0,
  blocks: 0,
  turnovers: 0,
  ...extra,
});

export function hooprRecords(): HooprRecord[] {
  return [
    {
      player: { id: '100', name: 'Test Guard', position: 'G', team: '1' },
      games: [
        {
          game: GAMES.monday,
          participation: 'PLAYED',
          minutes: 30,
          didNotPlay: false,
          stats: line(20, {
            rebounds: 8,
            assists: 4,
            steals: 2,
            blocks: 1,
            turnovers: 3,
          }),
          evidence: box,
        },
        // D33 item 7: zero minutes without the flag is a zero-point game.
        {
          game: GAMES.saturday,
          participation: 'DID_NOT_PLAY',
          minutes: 0,
          didNotPlay: false,
          stats: line(0),
          evidence: box,
        },
      ],
    },
    {
      player: { id: '200', name: 'Test Forward', position: 'F', team: '2' },
      games: [
        // D33 item 8: no box score row is no observation.
        {
          game: GAMES.monday,
          participation: 'ABSENT',
          minutes: null,
          didNotPlay: false,
          stats: null,
          evidence: box,
        },
        {
          game: GAMES.tournament,
          participation: 'PLAYED',
          minutes: 25,
          didNotPlay: false,
          stats: line(12),
          evidence: box,
        },
      ],
    },
    {
      player: { id: '300', name: 'Test Center', position: 'C', team: '3' },
      games: [
        {
          game: GAMES.saturday,
          participation: 'PLAYED',
          minutes: 22,
          didNotPlay: false,
          stats: line(10, { rebounds: 10 }),
          evidence: box,
        },
        {
          game: GAMES.tournament,
          participation: 'DID_NOT_PLAY',
          minutes: null,
          didNotPlay: true,
          stats: null,
          evidence: box,
        },
      ],
    },
    // Team 4 has no game this week.
    {
      player: { id: '400', name: 'Idle Guard', position: 'G', team: '4' },
      games: [],
    },
  ];
}

export async function hooprFixture(
  records: HooprRecord[] = hooprRecords(),
  options: { manual?: boolean; perChunk?: number } = {},
) {
  const size = options.perChunk ?? 2;
  const chunks: string[] = [];
  for (let index = 0; index < records.length; index += size)
    chunks.push(
      JSON.stringify({ records: records.slice(index, index + size) }),
    );
  const manifest = hooprManifestSchema.parse({
    schemaVersion: 'fpm-hoopr-v1',
    mode: options.manual ? 'MANUAL' : 'AUTOMATIC',
    season: 2027,
    week: 6,
    retrievedAt: '2026-12-14T09:00:00Z',
    expectedGameIds: [
      ...new Set(records.flatMap((r) => r.games.map((g) => g.game.id))),
    ],
    packages: { R: '4.6.1', hoopR: '2.1.0' },
    sources: [
      {
        name: 'espn-box-scores',
        url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary',
        sha256: 'a'.repeat(64),
        updatedAt: null,
      },
    ],
    chunks: await Promise.all(
      chunks.map(async (body) => ({
        sha256: await sha256(body),
        bytes: new TextEncoder().encode(body).byteLength,
        rows: JSON.parse(body).records.length,
      })),
    ),
  });
  return { manifest, chunks };
}
