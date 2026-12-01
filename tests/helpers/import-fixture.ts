import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  importManifestSchema,
  importChunkSchema,
  type ImportRecord,
} from '../../src/shared/import-contract';
import { sha256 } from '../../src/worker/imports/service';

export function historicalFixture() {
  const fixture = JSON.parse(
    gunzipSync(
      readFileSync('tests/fixtures/nflverse-2025-week1.json.gz'),
    ).toString('utf8'),
  ) as { manifest: unknown; chunks: string[] };
  return {
    manifest: importManifestSchema.parse(fixture.manifest),
    chunks: fixture.chunks,
  };
}
export async function smallFixture(
  mutate?: (record: ImportRecord) => void,
  manual = false,
) {
  const source = historicalFixture();
  const record = importChunkSchema
    .parse(JSON.parse(source.chunks[0]!))
    .records.find((row) => row.player.id === '00-0023459')!;
  mutate?.(record);
  const body = JSON.stringify({ records: [record] });
  const manifest = importManifestSchema.parse({
    ...source.manifest,
    mode: manual ? 'MANUAL' : 'AUTOMATIC',
    expectedGameIds: [record.game!.id],
    chunks: [
      {
        sha256: await sha256(body),
        bytes: new TextEncoder().encode(body).byteLength,
        rows: 1,
      },
    ],
  });
  return { manifest, chunks: [body], record };
}
