import {
  importChunkSchema,
  importManifestSchema,
  validateDataset,
  readinessIssues,
  IMPORT_SCHEMA,
  type ImportManifest,
  type ImportRecord,
} from '../../shared/import-contract';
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
export async function contentHash(manifest: ImportManifest) {
  return sha256(
    [
      IMPORT_SCHEMA,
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
    manifest: importManifestSchema.parse(JSON.parse(row.manifest_json)),
  };
}
export async function registerImport(db: D1Database, manifest: ImportManifest) {
  const id = await contentHash(manifest);
  await db
    .prepare(
      `INSERT INTO data_imports(id,provider,source_url,source_checksum,schema_version,manifest_json,retrieved_at)
    SELECT ?, 'nflverse', ?, ?, ?, ?, ? WHERE NOT EXISTS(SELECT 1 FROM data_imports WHERE id=?)`,
    )
    .bind(
      id,
      manifest.sources[0]!.url,
      id,
      IMPORT_SCHEMA,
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
  const parsed = importChunkSchema.safeParse(JSON.parse(body));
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
  const records: ImportRecord[] = [];
  for (const chunk of chunks.results) {
    const expected = imported.manifest.chunks[chunk.chunk_index]!;
    if ((await sha256(chunk.body_json)) !== expected.sha256)
      throw new ImportError('Stored chunk checksum mismatch', 409);
    const parsed = importChunkSchema.parse(JSON.parse(chunk.body_json));
    if (parsed.records.length !== expected.rows)
      throw new ImportError('Stored chunk row count mismatch', 409);
    records.push(...parsed.records);
  }
  try {
    validateDataset(imported.manifest, records);
  } catch (error) {
    throw new ImportError((error as Error).message);
  }
  return {
    imported,
    chunks: chunks.results,
    records,
    issues: readinessIssues(records),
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

export async function completeImport(
  db: D1Database,
  id: string,
  actor: string,
) {
  const data = await readStaged(db, id);
  if (data.imported.status === 'COMPLETE') return previewImport(db, id);
  if (data.imported.status !== 'STAGING')
    throw new ImportError('Import cannot be completed', 409);
  const statements: D1PreparedStatement[] = [];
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
  const selected = requiredPlayerIds.map((playerId) => {
    const record = records.find((row) => row.player.id === playerId);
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
