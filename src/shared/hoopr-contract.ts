import { z } from 'zod';
import { scoreStats } from './engine/scoring';
import type { GameHistoryEntry } from './engine/history';
import { NCAAM } from './sports';

/**
 * fpm-hoopr-v1: one men's college basketball scoring week (D33) built from
 * ESPN box scores by hoopR. A record is one player's week: every game his team
 * played that week, each with its own participation, statistics and evidence.
 */
export const HOOPR_SCHEMA = 'fpm-hoopr-v1';
export const HOOPR_CHUNK_BYTES = 256 * 1024;
export const HOOPR_CHUNK_RECORDS = 200;
export const HOOPR_MAX_CHUNKS = 48;
/** A team plays at most a handful of games in one Monday-to-Sunday week. */
export const HOOPR_MAX_TEAM_GAMES = 7;

const espnId = z.string().regex(/^\d{1,12}$/);
const text = z.string().min(1).max(500);
const time = z.iso.datetime();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const url = z
  .url()
  .max(1000)
  .refine((value) => value.startsWith('https://'), 'Use an HTTPS evidence URL');

export const basketballStatsSchema = z.strictObject({
  points: count,
  rebounds: count,
  assists: count,
  steals: count,
  blocks: count,
  turnovers: count,
});
export type BasketballStats = z.infer<typeof basketballStatsSchema>;

export const hooprGameSchema = z
  .strictObject({
    id: espnId,
    season: z.number().int().min(2000).max(2100),
    week: z.number().int().min(1).max(30),
    // D33 item 4: conference tournaments and the postseason are stored but
    // produce no observations.
    kind: z.enum(['REGULAR', 'CONFERENCE_TOURNAMENT', 'POSTSEASON']),
    homeTeam: espnId,
    awayTeam: espnId,
    kickoffAt: time,
    status: z.enum([
      'SCHEDULED',
      'IN_PROGRESS',
      'FINAL',
      'POSTPONED',
      'CANCELLED',
      'UNKNOWN',
    ]),
    finalObservedAt: time.nullable(),
    reference: url,
  })
  .superRefine((game, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (game.homeTeam === game.awayTeam) fail('Game teams must differ');
    if (
      game.status === 'FINAL' &&
      (!game.finalObservedAt ||
        Date.parse(game.finalObservedAt) < Date.parse(game.kickoffAt))
    )
      fail('Final games require evidence observed after tip-off');
    if (game.status !== 'FINAL' && game.finalObservedAt !== null)
      fail('Unfinished games cannot have a final timestamp');
  });

/**
 * PLAYED: a box score row with minutes, or with zero minutes and a nonzero
 * statistic (D33 item 9). DID_NOT_PLAY: a row flagged did not
 * play, or a row with zero minutes (D33 item 7); a zero-point observation.
 * ABSENT: the final box score has no row for the player (D33 item 8); no
 * observation. GAME_NOT_PLAYED: the game was postponed or canceled, or the
 * season ended without a final result (D33 item 10); no observation. UNKNOWN blocks the player until a manual import resolves it.
 */
export const hooprAppearanceSchema = z
  .strictObject({
    game: hooprGameSchema,
    participation: z.enum([
      'PLAYED',
      'DID_NOT_PLAY',
      'ABSENT',
      'GAME_NOT_PLAYED',
      'UNKNOWN',
    ]),
    minutes: count.nullable(),
    didNotPlay: z.boolean(),
    stats: basketballStatsSchema.nullable(),
    evidence: z.strictObject({
      kind: z.enum([
        'BOX_SCORE',
        'SCHEDULE',
        'SEASON_ENDED',
        'UNRESOLVED',
        'MANUAL',
      ]),
      detail: text,
      reason: z.string().max(1000).optional(),
    }),
  })
  .superRefine((row, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    const { participation, evidence, game } = row;
    const manual = evidence.kind === 'MANUAL';
    if (manual && !evidence.reason?.trim())
      fail('Manual evidence requires a reason');
    if (participation === 'UNKNOWN') {
      if (!['UNRESOLVED', 'MANUAL'].includes(evidence.kind))
        fail('Unknown participation requires unresolved evidence');
      return;
    }
    if (participation === 'GAME_NOT_PLAYED') {
      if (evidence.kind === 'SEASON_ENDED') {
        if (['FINAL', 'POSTPONED', 'CANCELLED'].includes(game.status))
          fail('Only a game that never finished can end with its season');
      } else if (!['POSTPONED', 'CANCELLED'].includes(game.status))
        fail('Only a postponed or canceled game can go unplayed');
      else if (!['SCHEDULE', 'MANUAL'].includes(evidence.kind))
        fail('An unplayed game requires schedule evidence');
      if (row.stats !== null || row.minutes !== null || row.didNotPlay)
        fail('An unplayed game has no box score');
      return;
    }
    if (!['BOX_SCORE', 'MANUAL'].includes(evidence.kind))
      fail('Participation requires box score evidence');
    if (game.status !== 'FINAL' && !manual)
      fail('Box score participation requires a final game');
    if (participation === 'PLAYED') {
      if (row.didNotPlay || row.minutes === null)
        fail('A player who played has minutes and no did-not-play flag');
      if (row.stats === null) fail('A player who played has statistics');
      else if (
        row.minutes === 0 &&
        Object.values(row.stats).every((value) => value === 0)
      )
        fail('Zero minutes with no statistics is did not play');
    } else if (participation === 'DID_NOT_PLAY') {
      if (!row.didNotPlay && row.minutes !== 0)
        fail('Did not play requires the flag or zero minutes');
      if (row.stats && Object.values(row.stats).some((value) => value !== 0))
        fail('A player who did not play cannot have nonzero statistics');
    } else if (row.stats !== null || row.minutes !== null || row.didNotPlay)
      fail('An absent player has no box score row');
    if (row.stats) {
      try {
        scoreStats(row.stats, NCAAM.scoring);
      } catch {
        fail('Scoring statistics are invalid');
      }
    }
  });

export const hooprRecordSchema = z
  .strictObject({
    player: z.strictObject({
      id: espnId,
      name: z.string().min(1).max(150),
      position: z.enum(['G', 'F', 'C']),
      team: espnId,
    }),
    // Empty when the player's team has no game this week.
    games: z.array(hooprAppearanceSchema).max(HOOPR_MAX_TEAM_GAMES),
  })
  .superRefine((record, ctx) => {
    const ids = record.games.map((row) => row.game.id);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate player game' });
    for (const row of record.games)
      if (![row.game.homeTeam, row.game.awayTeam].includes(record.player.team))
        ctx.addIssue({
          code: 'custom',
          message: 'Player team does not match the game',
        });
  });

export const hooprChunkSchema = z.strictObject({
  records: z.array(hooprRecordSchema).min(1).max(HOOPR_CHUNK_RECORDS),
});

export const hooprManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(HOOPR_SCHEMA),
    mode: z.enum(['AUTOMATIC', 'MANUAL']),
    season: z.number().int().min(2000).max(2100),
    week: z.number().int().min(1).max(30),
    retrievedAt: time,
    expectedGameIds: z.array(espnId).min(1).max(1500),
    packages: z.record(z.string().min(1).max(80), z.string().min(1).max(80)),
    sources: z
      .array(
        z.strictObject({
          name: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/),
          url,
          sha256: hash,
          updatedAt: time.nullable(),
        }),
      )
      .min(1)
      .max(8),
    chunks: z
      .array(
        z.strictObject({
          sha256: hash,
          bytes: z.number().int().min(1).max(HOOPR_CHUNK_BYTES),
          rows: z.number().int().min(1).max(HOOPR_CHUNK_RECORDS),
        }),
      )
      .min(1)
      .max(HOOPR_MAX_CHUNKS),
  })
  .superRefine((manifest, ctx) => {
    if (
      new Set(manifest.expectedGameIds).size !== manifest.expectedGameIds.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate expected games' });
    if (
      new Set(manifest.sources.map((s) => s.name)).size !==
      manifest.sources.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate sources' });
    if (!manifest.packages.R || !manifest.packages.hoopR)
      ctx.addIssue({
        code: 'custom',
        message: 'Record R and hoopR versions',
      });
  });

export type HooprManifest = z.infer<typeof hooprManifestSchema>;
export type HooprRecord = z.infer<typeof hooprRecordSchema>;
export interface HooprIssue {
  playerId: string;
  gameId: string | null;
  message: string;
}

/** Only regular-season games can block a player: other games add nothing. */
export function hooprReadinessIssues(
  records: readonly HooprRecord[],
): HooprIssue[] {
  return records.flatMap((record) =>
    record.games.flatMap((row) => {
      if (row.game.kind !== 'REGULAR') return [];
      const messages: string[] = [];
      if (row.participation === 'UNKNOWN')
        messages.push('Participation needs game-specific evidence');
      else if (
        row.participation !== 'GAME_NOT_PLAYED' &&
        row.game.status !== 'FINAL'
      )
        messages.push('Game is not confirmed final');
      return messages.map((message) => ({
        playerId: record.player.id,
        gameId: row.game.id,
        message,
      }));
    }),
  );
}

export function validateHooprDataset(
  manifest: HooprManifest,
  records: readonly HooprRecord[],
): void {
  const seen = new Set<string>();
  const games = new Map<string, string>();
  const teamGames = new Map<string, Set<string>>();
  for (const record of records) {
    if (seen.has(record.player.id))
      throw new Error(
        `Duplicate player ${record.player.id} in weekly snapshot`,
      );
    seen.add(record.player.id);
    for (const row of record.games) {
      const game = row.game;
      if (manifest.mode === 'AUTOMATIC' && row.evidence.kind === 'MANUAL')
        throw new Error('Automatic imports cannot assert manual evidence');
      if (
        game.season !== manifest.season ||
        game.week !== manifest.week ||
        !manifest.expectedGameIds.includes(game.id)
      )
        throw new Error(`Wrong game scope for ${record.player.id}`);
      if (
        game.finalObservedAt &&
        Date.parse(game.finalObservedAt) > Date.parse(manifest.retrievedAt)
      )
        throw new Error('Game evidence is newer than retrieval');
      // D33 item 10 applies only after the season, so never within a day of
      // the game itself.
      if (
        row.evidence.kind === 'SEASON_ENDED' &&
        Date.parse(game.kickoffAt) + 86400000 >=
          Date.parse(manifest.retrievedAt)
      )
        throw new Error('A recent game cannot end with its season');
      const value = JSON.stringify(game);
      if (games.has(game.id) && games.get(game.id) !== value)
        throw new Error(`Conflicting game metadata ${game.id}`);
      games.set(game.id, value);
      for (const team of [game.homeTeam, game.awayTeam]) {
        if (!teamGames.has(team)) teamGames.set(team, new Set());
        teamGames.get(team)!.add(game.id);
      }
    }
  }
  if (manifest.expectedGameIds.some((game) => !games.has(game)))
    throw new Error('Expected game coverage is incomplete');
  // A record lists every game its team played that week, so a game without a
  // row for the player is an explicit ABSENT, never an omission.
  for (const record of records) {
    const expected = teamGames.get(record.player.team) ?? new Set<string>();
    if (
      record.games.length !== expected.size ||
      record.games.some((row) => !expected.has(row.game.id))
    )
      throw new Error(`Incomplete team games for ${record.player.id}`);
  }
}

/** Game history from the records of a complete import: regular-season games
 * a player played or sat out with a box score row. */
export function hooprHistory(
  importId: string,
  manifest: HooprManifest,
  records: readonly HooprRecord[],
): GameHistoryEntry[] {
  return records.flatMap((record) =>
    record.games
      .filter(
        (row) =>
          row.game.kind === 'REGULAR' &&
          (row.participation === 'PLAYED' ||
            row.participation === 'DID_NOT_PLAY'),
      )
      .map((row) => {
        const revisionId = `${importId}:${record.player.id}:${row.game.id}`;
        return {
          playerId: `espn:${record.player.id}`,
          gameId: `espn:${row.game.id}`,
          season: manifest.season,
          seasonType: 'REG' as const,
          kickoffAt: row.game.kickoffAt,
          completedAt: row.game.finalObservedAt,
          gameStatus: 'FINAL' as const,
          participation: row.participation as 'PLAYED' | 'DID_NOT_PLAY',
          dataComplete: true,
          revisionId,
          importId,
          availableAt: manifest.retrievedAt,
          evidenceIds: [`${revisionId}:evidence`],
          stats: row.stats,
        };
      }),
  );
}
