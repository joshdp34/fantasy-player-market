import { sportForLeague } from '../../shared/sports';
import type { GameHistoryEntry } from '../../shared/engine/history';
import type { ImportRecord } from '../../shared/import-contract';
import type { HooprRecord } from '../../shared/hoopr-contract';
import { readHooprImportHistory, readImportHistory } from '../imports/service';

/**
 * What settlement and initialization need to know about a competition's
 * league (D33): its import schema, player ID prefix, positions and final week.
 */
export type League = 'NFL' | 'NCAAM';

export function asLeague(value: string): League {
  if (value !== 'NFL' && value !== 'NCAAM')
    throw new RangeError(`Unsupported league ${value}`);
  return value;
}

/** The import schema of a league. */
export const IMPORT_SCHEMAS: Record<League, string> = {
  NFL: 'fpm-nflverse-v1',
  NCAAM: 'fpm-hoopr-v1',
};
/** SQL for the import schema of the league in column expression `column`. */
export const importSchemaSql = (column: string) =>
  `(CASE ${column} WHEN 'NCAAM' THEN 'fpm-hoopr-v1' ELSE 'fpm-nflverse-v1' END)`;

const PREFIX: Record<League, string> = { NFL: 'nflverse:', NCAAM: 'espn:' };
/** Provider IDs, as import records name players, from pool player IDs. */
export const externalIds = (league: League, ids: readonly string[]) =>
  ids.map((id) => id.slice(PREFIX[league].length));
export const internalId = (league: League, id: string) =>
  `${PREFIX[league]}${id}`;

export const positionsFor = (league: League) =>
  sportForLeague(league).positions;

/** NFL seasons always end at week 18. */
export const NFL_FINAL_WEEK = 18;

export type WeekImport =
  | {
      league: 'NFL';
      manifest: { season: number; week: number };
      history: GameHistoryEntry[];
      records: ImportRecord[];
    }
  | {
      league: 'NCAAM';
      manifest: { season: number; week: number; expectedGameIds: string[] };
      history: GameHistoryEntry[];
      records: HooprRecord[];
    };

/** A complete weekly import's history for the required players. */
export async function readWeekImport(
  db: D1Database,
  league: League,
  importId: string,
  requiredExternal: readonly string[],
): Promise<WeekImport> {
  if (league === 'NCAAM') {
    const read = await readHooprImportHistory(db, importId, requiredExternal);
    return {
      league,
      manifest: read.manifest,
      history: read.history,
      records: read.records,
    };
  }
  const read = await readImportHistory(db, importId, requiredExternal);
  return {
    league,
    manifest: read.manifest,
    history: read.history,
    records: read.records,
  };
}

/** Whether a no-history attestation conflicts with the week's evidence. */
export function hasGameEvidence(week: WeekImport, externalId: string) {
  if (week.league === 'NCAAM')
    return week.history.some(
      (entry) => entry.playerId === internalId('NCAAM', externalId),
    );
  const record = week.records.find((row) => row.player.id === externalId);
  return !!record && record.game !== null;
}
