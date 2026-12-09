import {
  importChunkSchema,
  importManifestSchema,
  validateDataset,
  readinessIssues,
  IMPORT_SCHEMA,
  type ImportManifest,
  type ImportRecord,
} from '../../shared/import-contract';
import {
  hooprChunkSchema,
  hooprHistory,
  hooprManifestSchema,
  hooprReadinessIssues,
  validateHooprDataset,
  HOOPR_SCHEMA,
  type HooprManifest,
  type HooprRecord,
} from '../../shared/hoopr-contract';
import { z } from 'zod';
import { STAT_NAMES } from '../../shared/engine/scoring';
import type { GameHistoryEntry } from '../../shared/engine/history';

export class ImportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 | 422 = 422,
  ) {
    super(message);
  }
}
export async function sha256(value: string): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
    ),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}
/** Either import schema. The schema version selects every later step. */
export const anyManifestSchema = z.union([
  importManifestSchema,
  hooprManifestSchema,
]);
export type AnyManifest = ImportManifest | HooprManifest;
const isHoopr = (manifest: AnyManifest): manifest is HooprManifest =>
  manifest.schemaVersion === HOOPR_SCHEMA;
export async function contentHash(manifest: AnyManifest) {
  return sha256(
    [
      manifest.schemaVersion,
      manifest.mode,
      manifest.season,
      manifest.week,
      ...manifest.expectedGameIds,
      ...manifest.chunks.map((chunk) => chunk.sha256),
    ].join('\n'),
  );
}
type ImportRow = {
  id: string;
  manifest_json: string;
  status: string;
  retrieved_at: number;
  row_count: number;
};
async function findImport(db: D1Database, id: string) {
  const row = await db
    .prepare(
      'SELECT id,manifest_json,status,retrieved_at,row_count FROM data_imports WHERE id=?',
    )
    .bind(id)
    .first<ImportRow>();
  if (!row) throw new ImportError('Import not found', 404);
  return {
    ...row,
    manifest: anyManifestSchema.parse(
      JSON.parse(row.manifest_json),
    ) as AnyManifest,
  };
}
export async function registerImport(db: D1Database, manifest: AnyManifest) {
  const id = await contentHash(manifest);
  await db
    .prepare(
      `INSERT INTO data_imports(id,provider,source_url,source_checksum,schema_version,manifest_json,retrieved_at)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS(SELECT 1 FROM data_imports WHERE id=?)`,
    )
    .bind(
      id,
      isHoopr(manifest) ? 'hoopR' : 'nflverse',
      manifest.sources[0]!.url,
      id,
      manifest.schemaVersion,
      JSON.stringify(manifest),
      Date.parse(manifest.retrievedAt),
      id,
    )
    .run();
  const stored = await findImport(db, id);
  // The first accepted manifest owns provenance; repeated content does not rewrite retrieval time.
  if (
    stored.manifest.mode !== manifest.mode ||
    stored.manifest.chunks.some(
      (chunk, index) =>
        chunk.sha256 !== manifest.chunks[index]?.sha256 ||
        chunk.rows !== manifest.chunks[index]?.rows ||
        chunk.bytes !== manifest.chunks[index]?.bytes,
    )
  )
    throw new ImportError('Import identity conflicts with its manifest', 409);
  return { id, status: stored.status, rowCount: stored.row_count };
}
export async function importMode(db: D1Database, id: string) {
  return (await findImport(db, id)).manifest.mode;
}

export async function stageChunk(
  db: D1Database,
  id: string,
  index: number,
  body: string,
) {
  const imported = await findImport(db, id);
  const expected = imported.manifest.chunks[index];
  if (!expected || !Number.isInteger(index))
    throw new ImportError('Unknown chunk index', 400);
  if (
    new TextEncoder().encode(body).byteLength !== expected.bytes ||
    (await sha256(body)) !== expected.sha256
  )
    throw new ImportError('Chunk checksum or byte length does not match');
  const parsed = (
    isHoopr(imported.manifest) ? hooprChunkSchema : importChunkSchema
  ).safeParse(JSON.parse(body));
  if (!parsed.success)
    throw new ImportError(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')
        .slice(0, 2000),
    );
  if (parsed.data.records.length !== expected.rows)
    throw new ImportError('Chunk row count does not match');
  const existing = await db
    .prepare(
      'SELECT sha256 FROM import_chunks WHERE import_id=? AND chunk_index=?',
    )
    .bind(id, index)
    .first<{ sha256: string }>();
  if (existing) {
    if (existing.sha256 !== expected.sha256)
      throw new ImportError('Chunk conflict', 409);
    return;
  }
  if (imported.status !== 'STAGING')
    throw new ImportError('Import no longer accepts chunks', 409);
  await db
    .prepare(
      `INSERT INTO import_chunks(import_id,chunk_index,sha256,body_json)
    SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM data_imports WHERE id=? AND status='STAGING')
    AND NOT EXISTS(SELECT 1 FROM import_chunks WHERE import_id=? AND chunk_index=?)`,
    )
    .bind(id, index, expected.sha256, body, id, id, index)
    .run();
}

async function readStaged(db: D1Database, id: string) {
  const imported = await findImport(db, id);
  const chunks = await db
    .prepare(
      'SELECT chunk_index,body_json FROM import_chunks WHERE import_id=? ORDER BY chunk_index',
    )
    .bind(id)
    .all<{ chunk_index: number; body_json: string }>();
  if (chunks.results.length !== imported.manifest.chunks.length)
    throw new ImportError(
      'Upload incomplete: one or more chunks are missing',
      409,
    );
  const manifest = imported.manifest;
  const records: (ImportRecord | HooprRecord)[] = [];
  for (const chunk of chunks.results) {
    const expected = manifest.chunks[chunk.chunk_index]!;
    if ((await sha256(chunk.body_json)) !== expected.sha256)
      throw new ImportError('Stored chunk checksum mismatch', 409);
    const parsed = (
      isHoopr(manifest) ? hooprChunkSchema : importChunkSchema
    ).parse(JSON.parse(chunk.body_json));
    if (parsed.records.length !== expected.rows)
      throw new ImportError('Stored chunk row count mismatch', 409);
    records.push(...parsed.records);
  }
  try {
    if (isHoopr(manifest))
      validateHooprDataset(manifest, records as HooprRecord[]);
    else validateDataset(manifest, records as ImportRecord[]);
  } catch (error) {
    throw new ImportError((error as Error).message);
  }
  return {
    imported,
    chunks: chunks.results,
    records,
    issues: isHoopr(manifest)
      ? hooprReadinessIssues(records as HooprRecord[])
      : readinessIssues(records as ImportRecord[]),
  };
}
export async function previewImport(db: D1Database, id: string) {
  const data = await readStaged(db, id);
  return {
    id,
    status: data.imported.status,
    rowCount: data.records.length,
    issues: data.issues,
    readyForAllImportedPlayers: data.issues.length === 0,
  };
}

/** The receipt actor for the automatic import credential. */
export const AUTOMATIC_ACTOR = 'github-actions:nflverse';
export async function completeImport(
  db: D1Database,
  id: string,
  actor: string,
) {
  const data = await readStaged(db, id);
  if (data.imported.status === 'COMPLETE') return previewImport(db, id);
  // The automatic credential is shared by both importers; the receipt names
  // the one that built this import.
  if (actor === AUTOMATIC_ACTOR && isHoopr(data.imported.manifest))
    actor = 'github-actions:hoopR';
  if (data.imported.status !== 'STAGING')
    throw new ImportError('Import cannot be completed', 409);
  const statements: D1PreparedStatement[] = isHoopr(data.imported.manifest)
    ? hooprStatements(
        db,
        id,
        data.imported.retrieved_at,
        data.chunks.map(
          (chunk) =>
            hooprChunkSchema.parse(JSON.parse(chunk.body_json)).records,
        ),
      )
    : [];
  if (!isHoopr(data.imported.manifest))
    for (const chunk of data.chunks) {
      // One bounded JSON parameter per statement avoids D1's SQL-variable limit.
      const source = `FROM json_each(?,'$.records') r WHERE EXISTS(SELECT 1 FROM data_imports WHERE id=? AND status='STAGING')`;
      statements.push(
        db
          .prepare(
            `INSERT INTO players(id,external_player_id,display_name,position,team,status,updated_at)
      SELECT 'nflverse:'||json_extract(r.value,'$.player.id'), json_extract(r.value,'$.player.id'),json_extract(r.value,'$.player.name'),json_extract(r.value,'$.player.position'),json_extract(r.value,'$.player.team'),CASE WHEN json_extract(r.value,'$.participation')='NO_GAME' THEN 'RELEASED' ELSE 'ACTIVE' END,?
      ${source}
      ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,position=excluded.position,team=excluded.team,status=CASE WHEN excluded.status='RELEASED' THEN 'RELEASED' ELSE players.status END,updated_at=excluded.updated_at
      WHERE excluded.updated_at > players.updated_at`,
          )
          .bind(data.imported.retrieved_at, chunk.body_json, id),
      );
      statements.push(
        db
          .prepare(
            `INSERT INTO games(id,external_game_id,season,season_type,week,home_team,away_team,kickoff_at,status,source_updated_at)
      SELECT DISTINCT json_extract(r.value,'$.game.id'),json_extract(r.value,'$.game.id'),json_extract(r.value,'$.game.season'),'REG',json_extract(r.value,'$.game.week'),json_extract(r.value,'$.game.homeTeam'),json_extract(r.value,'$.game.awayTeam'),CAST(unixepoch(json_extract(r.value,'$.game.kickoffAt'))*1000 AS INTEGER),json_extract(r.value,'$.game.status'),?
      ${source} AND json_extract(r.value,'$.game.id') IS NOT NULL
      ON CONFLICT(id) DO UPDATE SET kickoff_at=excluded.kickoff_at,status=excluded.status,source_updated_at=excluded.source_updated_at
      WHERE excluded.source_updated_at > COALESCE(games.source_updated_at,0)`,
          )
          .bind(data.imported.retrieved_at, chunk.body_json, id),
      );
      statements.push(
        db
          .prepare(
            `INSERT INTO import_records(import_id,player_id,body_json)
      SELECT ?, 'nflverse:'||json_extract(r.value,'$.player.id'),r.value ${source}`,
          )
          .bind(id, chunk.body_json, id),
      );
      statements.push(
        db
          .prepare(
            `INSERT INTO player_game_stats(id,import_id,player_id,game_id,participation_status,participation_evidence_json,${STAT_NAMES.join(',')})
      SELECT ?||':'||json_extract(r.value,'$.player.id'), ?, 'nflverse:'||json_extract(r.value,'$.player.id'),json_extract(r.value,'$.game.id'),json_extract(r.value,'$.participation'),json_extract(r.value,'$.evidence'),${STAT_NAMES.map((name) => `json_extract(r.value,'$.stats.${name}')`).join(',')}
      ${source} AND json_extract(r.value,'$.game.id') IS NOT NULL`,
          )
          .bind(id, id, chunk.body_json, id),
      );
    }
  statements.push(
    db
      .prepare(
        `INSERT INTO import_receipts(import_id,credential_actor,mode,issues_json,accepted_at)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM data_imports WHERE id=? AND status='STAGING')`,
      )
      .bind(
        id,
        actor,
        data.imported.manifest.mode,
        JSON.stringify(data.issues),
        Date.now(),
        id,
      ),
  );
  statements.push(
    db
      .prepare(
        `UPDATE data_imports SET status='COMPLETE',row_count=?,completed_at=?,error_message=NULL WHERE id=? AND status='STAGING'`,
      )
      .bind(data.records.length, Date.now(), id),
  );
  await db.batch(statements);
  return previewImport(db, id);
}

/** Only complete imports are visible to history/settlement callers. Required IDs come from the competition pool. */
export async function readImportHistory(
  db: D1Database,
  id: string,
  requiredPlayerIds: readonly string[],
) {
  const [header, rows] = await db.batch([
    db
      .prepare('SELECT id,manifest_json,status FROM data_imports WHERE id=?')
      .bind(id),
    db
      .prepare('SELECT body_json FROM import_records WHERE import_id=?')
      .bind(id),
  ]);
  const raw = header!.results[0] as
    { id: string; manifest_json: string; status: string } | undefined;
  if (!raw) throw new ImportError('Import not found', 404);
  if (JSON.parse(raw.manifest_json).schemaVersion !== IMPORT_SCHEMA)
    throw new ImportError('Import is not an NFL import', 409);
  const imported = {
    ...raw,
    manifest: importManifestSchema.parse(JSON.parse(raw.manifest_json)),
  };
  if (imported.status !== 'COMPLETE')
    throw new ImportError('Import is not complete', 409);
  const records = (rows!.results as { body_json: string }[]).map((row) =>
    importChunkSchema.shape.records.element.parse(
      JSON.parse(String(row.body_json)),
    ),
  );
  // Index once; like Array.find, the first record for a player wins.
  const byPlayer = new Map<string, (typeof records)[number]>();
  for (const row of records)
    if (!byPlayer.has(row.player.id)) byPlayer.set(row.player.id, row);
  const selected = requiredPlayerIds.map((playerId) => {
    const record = byPlayer.get(playerId);
    if (!record)
      throw new ImportError(
        `No imported record for required player ${playerId}`,
      );
    return record;
  });
  const issues = readinessIssues(selected);
  if (issues.length)
    throw new ImportError(
      issues.map((issue) => `${issue.playerId}: ${issue.message}`).join('; '),
    );
  const history: GameHistoryEntry[] = selected
    .filter((row) => row.game !== null)
    .map((row) => ({
      playerId: `nflverse:${row.player.id}`,
      gameId: row.game!.id,
      season: imported.manifest.season,
      seasonType: 'REG',
      kickoffAt: row.game!.kickoffAt,
      completedAt: row.game!.finalObservedAt,
      gameStatus: 'FINAL',
      participation: row.participation as
        'PLAYED' | 'INACTIVE' | 'DID_NOT_PLAY',
      dataComplete: true,
      revisionId: `${id}:${row.player.id}`,
      importId: id,
      availableAt: imported.manifest.retrievedAt,
      evidenceIds: [`${id}:${row.player.id}:evidence`],
      stats: row.stats,
    }));
  return {
    manifest: imported.manifest,
    records,
    history,
    byes: selected
      .filter((row) => row.participation === 'BYE')
      .map((row) => `nflverse:${row.player.id}`),
    noGames: selected
      .filter((row) => row.participation === 'NO_GAME')
      .map((row) => `nflverse:${row.player.id}`),
  };
}

/**
 * Completion statements for an fpm-hoopr-v1 import. The Worker builds compact
 * JSON lists from the parsed chunks, so each chunk's records are bound once in
 * full and the players, games and statistics only as small projections.
 */
function hooprStatements(
  db: D1Database,
  id: string,
  retrievedAt: number,
  chunks: HooprRecord[][],
): D1PreparedStatement[] {
  const staging = `EXISTS(SELECT 1 FROM data_imports WHERE id=? AND status='STAGING')`;
  return chunks.flatMap((records) => {
    const players = records.map((record) => ({
      id: `espn:${record.player.id}`,
      external: record.player.id,
      name: record.player.name,
      position: record.player.position,
      team: record.player.team,
    }));
    const games = new Map<string, Record<string, unknown>>();
    const stats: Record<string, unknown>[] = [];
    for (const record of records)
      for (const row of record.games) {
        const game = row.game;
        games.set(game.id, {
          id: `espn:${game.id}`,
          external: game.id,
          season: game.season,
          seasonType: game.kind === 'REGULAR' ? 'REG' : 'POST',
          week: game.week,
          home: game.homeTeam,
          away: game.awayTeam,
          kickoff: Date.parse(game.kickoffAt),
          status: game.status,
        });
        // Absent players and unplayed games have no box score row to keep.
        if (
          row.participation === 'ABSENT' ||
          row.participation === 'GAME_NOT_PLAYED'
        )
          continue;
        stats.push({
          id: `${id}:${record.player.id}:${game.id}`,
          playerId: `espn:${record.player.id}`,
          gameId: `espn:${game.id}`,
          participation: row.participation,
          evidence: { ...row.evidence, reference: game.reference },
          stats: row.stats,
          minutes: row.minutes,
        });
      }
    const bodies = records.map((record) => ({
      playerId: `espn:${record.player.id}`,
      body: record,
    }));
    return [
      db
        .prepare(
          `INSERT INTO players(id,external_player_id,provider,sport,league,display_name,position,team,status,updated_at)
      SELECT json_extract(p.value,'$.id'),json_extract(p.value,'$.external'),'hoopR','basketball','NCAAM',json_extract(p.value,'$.name'),json_extract(p.value,'$.position'),json_extract(p.value,'$.team'),'ACTIVE',?
      FROM json_each(?) p WHERE ${staging}
      ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,position=excluded.position,team=excluded.team,updated_at=excluded.updated_at
      WHERE excluded.updated_at > players.updated_at`,
        )
        .bind(retrievedAt, JSON.stringify(players), id),
      db
        .prepare(
          `INSERT INTO games(id,provider,external_game_id,league,season,season_type,week,home_team,away_team,kickoff_at,status,source_updated_at)
      SELECT json_extract(g.value,'$.id'),'hoopR',json_extract(g.value,'$.external'),'NCAAM',json_extract(g.value,'$.season'),json_extract(g.value,'$.seasonType'),json_extract(g.value,'$.week'),json_extract(g.value,'$.home'),json_extract(g.value,'$.away'),json_extract(g.value,'$.kickoff'),json_extract(g.value,'$.status'),?
      FROM json_each(?) g WHERE ${staging}
      ON CONFLICT(id) DO UPDATE SET kickoff_at=excluded.kickoff_at,status=excluded.status,source_updated_at=excluded.source_updated_at
      WHERE excluded.source_updated_at > COALESCE(games.source_updated_at,0)`,
        )
        .bind(retrievedAt, JSON.stringify([...games.values()]), id),
      db
        .prepare(
          `INSERT INTO import_records(import_id,player_id,body_json)
      SELECT ?,json_extract(r.value,'$.playerId'),json_extract(r.value,'$.body') FROM json_each(?) r WHERE ${staging}`,
        )
        .bind(id, JSON.stringify(bodies), id),
      db
        .prepare(
          `INSERT INTO player_game_stats(id,import_id,player_id,game_id,participation_status,participation_evidence_json,stats_json,minutes)
      SELECT json_extract(s.value,'$.id'),?,json_extract(s.value,'$.playerId'),json_extract(s.value,'$.gameId'),json_extract(s.value,'$.participation'),json_extract(s.value,'$.evidence'),json_extract(s.value,'$.stats'),json_extract(s.value,'$.minutes')
      FROM json_each(?) s WHERE ${staging}`,
        )
        .bind(id, JSON.stringify(stats), id),
    ];
  });
}

/**
 * History from a complete fpm-hoopr-v1 import. Required IDs are ESPN athlete
 * IDs from the competition pool; a missing record or an unresolved regular
 * season game blocks them, as in readImportHistory. Only the required players'
 * records are read: a week holds about 5,700 players and the pool far fewer.
 */
export async function readHooprImportHistory(
  db: D1Database,
  id: string,
  requiredPlayerIds: readonly string[],
) {
  const [header, rows] = await db.batch([
    db
      .prepare('SELECT id,manifest_json,status FROM data_imports WHERE id=?')
      .bind(id),
    db
      .prepare(
        'SELECT body_json FROM import_records WHERE import_id=? AND player_id IN (SELECT value FROM json_each(?))',
      )
      .bind(
        id,
        JSON.stringify(requiredPlayerIds.map((playerId) => `espn:${playerId}`)),
      ),
  ]);
  const raw = header!.results[0] as
    { id: string; manifest_json: string; status: string } | undefined;
  if (!raw) throw new ImportError('Import not found', 404);
  const parsed = JSON.parse(raw.manifest_json);
  if (parsed.schemaVersion !== HOOPR_SCHEMA)
    throw new ImportError('Import is not a basketball import', 409);
  const manifest = hooprManifestSchema.parse(parsed);
  if (raw.status !== 'COMPLETE')
    throw new ImportError('Import is not complete', 409);
  const records = (rows!.results as { body_json: string }[]).map((row) =>
    hooprChunkSchema.shape.records.element.parse(
      JSON.parse(String(row.body_json)),
    ),
  );
  // D33 item 8: a complete week has a final box score for every expected
  // game, so a player with no record appeared in none of them and has no
  // observation, like a player missing from one box score. This covers a
  // player's weeks before their first game of a season.
  const selected = records;
  const issues = hooprReadinessIssues(selected);
  if (issues.length)
    throw new ImportError(
      issues
        .map((issue) => `${issue.playerId} ${issue.gameId}: ${issue.message}`)
        .join('; '),
    );
  return {
    manifest,
    records,
    history: hooprHistory(id, manifest, selected),
    // Players whose team had no game this week.
    idle: selected
      .filter((record) => record.games.length === 0)
      .map((record) => `espn:${record.player.id}`),
  };
}
