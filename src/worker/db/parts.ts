import { AuthError } from '../auth/security';

/** Hosted D1 limits a string, BLOB or row to 2,000,000 bytes (migration 0017). */
export const D1_VALUE_BYTES = 2_000_000;
/** Characters per stored part: at most 1.6 MB even at 4 bytes per character. */
export const PART_CHARS = 400_000;

export type PartKind =
  'INITIALIZATION' | 'INITIALIZATION_PREVIEW' | 'SETTLEMENT_RESULT';

/** Written into the owner row's JSON so readers can check every part arrived. */
export interface StoredRef {
  parts: number;
}

/** Splits text into parts without separating a UTF-16 surrogate pair. */
export function splitParts(value: string, size = PART_CHARS) {
  const parts: string[] = [];
  for (let start = 0; start < value.length;) {
    let end = Math.min(start + size, value.length);
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(value.slice(start, end));
    start = end;
  }
  return parts;
}

/** Insert statements for one value; run them in the owner row's batch. */
export function partStatements(
  db: D1Database,
  kind: PartKind,
  ownerId: string,
  value: string,
) {
  const parts = splitParts(value);
  return {
    ref: { parts: parts.length } satisfies StoredRef,
    statements: parts.map((body, index) =>
      db
        .prepare(
          'INSERT INTO stored_parts(kind,owner_id,part_index,body) VALUES(?,?,?,?)',
        )
        .bind(kind, ownerId, index, body),
    ),
  };
}

/** Reassembles a stored value, failing if any part is missing. */
export async function readParts(
  db: D1Database,
  kind: PartKind,
  ownerId: string,
  ref: StoredRef,
) {
  const rows = await db
    .prepare(
      'SELECT part_index,body FROM stored_parts WHERE kind=? AND owner_id=? ORDER BY part_index',
    )
    .bind(kind, ownerId)
    .all<{ part_index: number; body: string }>();
  const parts = rows.results;
  if (
    parts.length !== ref.parts ||
    parts.some((part, index) => part.part_index !== index)
  )
    throw new AuthError(
      409,
      'STORED_VALUE_INCOMPLETE',
      'A stored market value is incomplete.',
    );
  return parts.map((part) => part.body).join('');
}

/**
 * Reads JSON that may be an index with {"stored":{"parts":n}} or, for rows
 * written before migration 0017 or directly by tests, the complete value.
 */
export async function readStoredJson<T>(
  db: D1Database,
  kind: PartKind,
  ownerId: string,
  rowJson: string,
): Promise<T> {
  const row = JSON.parse(rowJson) as { stored?: StoredRef };
  if (!row.stored) return row as T;
  return JSON.parse(await readParts(db, kind, ownerId, row.stored)) as T;
}

/** UTF-8 size of a value bound to a D1 statement. */
export function byteLength(value: string) {
  return new TextEncoder().encode(value).length;
}
