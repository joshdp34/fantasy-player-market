import { z } from 'zod';
import { scoreStats, STAT_NAMES } from './engine/scoring';

export const IMPORT_SCHEMA = 'fpm-nflverse-v1';
export const MAX_CHUNK_BYTES = 96 * 1024;
export const MAX_CHUNKS = 48;
const id = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const text = z.string().min(1).max(500);
const time = z.iso.datetime();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const url = z
  .url()
  .max(1000)
  .refine((value) => value.startsWith('https://'), 'Use an HTTPS evidence URL');

export const rawStatsSchema = z.strictObject({
  passing_yards: z.number(),
  passing_touchdowns: count,
  interceptions: count,
  rushing_yards: z.number(),
  rushing_touchdowns: count,
  receptions: count,
  receiving_yards: z.number(),
  receiving_touchdowns: count,
  fumbles_lost: count,
  two_point_conversions: count,
});
export const gameImportSchema = z
  .strictObject({
    id,
    season: z.number().int().min(1999).max(2100),
    week: z.number().int().min(1).max(18),
    seasonType: z.literal('REG'),
    homeTeam: id,
    awayTeam: id,
    kickoffAt: time,
    status: z.enum(['SCHEDULED', 'FINAL', 'POSTPONED', 'CANCELLED', 'UNKNOWN']),
    finalObservedAt: time.nullable(),
    evidence: text,
  })
  .superRefine((game, ctx) => {
    if (game.homeTeam === game.awayTeam)
      ctx.addIssue({ code: 'custom', message: 'Game teams must differ' });
    if (
      game.status === 'FINAL' &&
      (!game.finalObservedAt ||
        Date.parse(game.finalObservedAt) < Date.parse(game.kickoffAt))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Final games require evidence observed after kickoff',
      });
    if (game.status !== 'FINAL' && game.finalObservedAt !== null)
      ctx.addIssue({
        code: 'custom',
        message: 'Unfinished games cannot have a final timestamp',
      });
  });

export const importRecordSchema = z
  .strictObject({
    player: z.strictObject({
      id: id.regex(/^00-\d{7}$/),
      name: z.string().min(1).max(150),
      position: z.enum(['QB', 'RB', 'WR', 'TE']),
      team: id,
    }),
    game: gameImportSchema.nullable(),
    participation: z.enum([
      'PLAYED',
      'INACTIVE',
      'DID_NOT_PLAY',
      'UNKNOWN',
      'BYE',
      'NO_GAME',
      // D25: on a practice squad, reserve list or no roster for the week.
      'NOT_ON_GAME_ROSTER',
    ]),
    stats: rawStatsSchema.nullable(),
    evidence: z.strictObject({
      kind: z.enum([
        'STATS',
        'SNAPS',
        'ROSTER',
        'UNRESOLVED',
        'SCHEDULE',
        'MANUAL',
      ]),
      reference: url,
      detail: text,
      reason: z.string().max(1000).optional(),
    }),
  })
  .superRefine((row, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (row.participation === 'NO_GAME') {
      // D26: the importer may assert no-game for a player on no roster this season.
      if (
        row.game !== null ||
        row.stats !== null ||
        !['ROSTER', 'MANUAL'].includes(row.evidence.kind)
      )
        fail(
          'No scheduled team game requires roster or reviewed evidence and no game or statistics',
        );
    } else if (row.participation === 'BYE') {
      if (
        row.game !== null ||
        row.stats !== null ||
        !['SCHEDULE', 'MANUAL'].includes(row.evidence.kind)
      )
        fail(
          'Byes require no game or statistics and explicit schedule evidence',
        );
    } else if (row.participation === 'NOT_ON_GAME_ROSTER') {
      if (
        row.game !== null ||
        row.stats !== null ||
        !['ROSTER', 'MANUAL'].includes(row.evidence.kind)
      )
        fail(
          'Players off the game-day roster require roster evidence and no game or statistics',
        );
    } else if (row.game === null)
      fail('Non-bye players require a scheduled game');
    if (
      row.game &&
      ![row.game.homeTeam, row.game.awayTeam].includes(row.player.team)
    )
      fail('Player team does not match the game');
    if (row.evidence.kind === 'MANUAL' && !row.evidence.reason?.trim())
      fail('Manual evidence requires a reason');
    // D25: the weekly roster's game-day inactive status, or an active player
    // absent from the team's snap counts, settles a final game automatically.
    if (
      row.participation === 'INACTIVE' &&
      !['ROSTER', 'MANUAL'].includes(row.evidence.kind)
    )
      fail('Inactivity requires roster or reviewed game-specific evidence');
    if (
      row.participation === 'DID_NOT_PLAY' &&
      !['SNAPS', 'MANUAL'].includes(row.evidence.kind)
    )
      fail('No participation requires snap-count or reviewed evidence');
    if (
      ['INACTIVE', 'DID_NOT_PLAY'].includes(row.participation) &&
      row.evidence.kind !== 'MANUAL' &&
      row.game?.status !== 'FINAL'
    )
      fail('Derived participation requires a final game');
    if (
      row.participation === 'PLAYED' &&
      !['STATS', 'SNAPS', 'MANUAL'].includes(row.evidence.kind)
    )
      fail('Participation requires positive evidence');
    if (
      ['INACTIVE', 'DID_NOT_PLAY'].includes(row.participation) &&
      row.stats &&
      STAT_NAMES.some((name) => row.stats![name] !== 0)
    )
      fail('Inactive or unused players cannot have nonzero statistics');
    if (row.stats) {
      try {
        scoreStats(row.stats);
      } catch {
        fail('Scoring statistics are invalid');
      }
    }
  });

export const importChunkSchema = z.strictObject({
  records: z.array(importRecordSchema).min(1).max(40),
});
export const importManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(IMPORT_SCHEMA),
    mode: z.enum(['AUTOMATIC', 'MANUAL']),
    season: z.number().int().min(1999).max(2100),
    week: z.number().int().min(1).max(18),
    retrievedAt: time,
    expectedGameIds: z.array(id).min(1).max(16),
    packages: z.record(z.string().min(1).max(80), z.string().min(1).max(80)),
    sources: z
      .array(
        z.strictObject({
          name: id,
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
          bytes: z.number().int().min(1).max(MAX_CHUNK_BYTES),
          rows: z.number().int().min(1).max(40),
        }),
      )
      .min(1)
      .max(MAX_CHUNKS),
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
    if (
      !manifest.packages.R ||
      !manifest.packages.nflreadr ||
      !manifest.packages.nflfastR
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Record R, nflreadr and nflfastR versions',
      });
  });

export type ImportManifest = z.infer<typeof importManifestSchema>;
export type ImportRecord = z.infer<typeof importRecordSchema>;
export interface ImportIssue {
  playerId: string;
  gameId: string | null;
  message: string;
}

export function readinessIssues(
  records: readonly ImportRecord[],
): ImportIssue[] {
  return records.flatMap((row) => {
    const messages: string[] = [];
    if (row.game && row.game.status !== 'FINAL')
      messages.push('Game is not confirmed final');
    if (row.participation === 'UNKNOWN')
      messages.push('Participation needs game-specific evidence');
    if (row.participation === 'PLAYED' && row.stats === null)
      messages.push('Complete raw statistics are missing');
    return messages.map((message) => ({
      playerId: row.player.id,
      gameId: row.game?.id ?? null,
      message,
    }));
  });
}

export function validateDataset(
  manifest: ImportManifest,
  records: readonly ImportRecord[],
): void {
  const seen = new Set<string>();
  const games = new Map<string, string>();
  for (const row of records) {
    if (seen.has(row.player.id))
      throw new Error(`Duplicate player ${row.player.id} in weekly snapshot`);
    seen.add(row.player.id);
    if (manifest.mode === 'AUTOMATIC' && row.evidence.kind === 'MANUAL')
      throw new Error('Automatic imports cannot assert manual evidence');
    if (row.game) {
      if (
        row.game.season !== manifest.season ||
        row.game.week !== manifest.week ||
        !manifest.expectedGameIds.includes(row.game.id)
      )
        throw new Error(`Wrong game scope for ${row.player.id}`);
      if (
        row.game.finalObservedAt &&
        Date.parse(row.game.finalObservedAt) > Date.parse(manifest.retrievedAt)
      )
        throw new Error('Game evidence is newer than retrieval');
      const value = JSON.stringify(row.game);
      if (games.has(row.game.id) && games.get(row.game.id) !== value)
        throw new Error(`Conflicting game metadata ${row.game.id}`);
      games.set(row.game.id, value);
    }
  }
  if (manifest.expectedGameIds.some((game) => !games.has(game)))
    throw new Error('Expected game coverage is incomplete');
  const scheduledTeams = new Set(
    records.flatMap((row) =>
      row.game ? [row.game.homeTeam, row.game.awayTeam] : [],
    ),
  );
  if (
    records.some(
      (row) =>
        row.participation === 'BYE' && scheduledTeams.has(row.player.team),
    )
  )
    throw new Error('A scheduled team cannot have a bye');
}
