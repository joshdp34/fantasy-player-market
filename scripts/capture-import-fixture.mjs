import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const artifact = process.argv[2];
const destination = process.argv[3];
if (!artifact || !destination)
  throw new Error('Pass an artifact directory and fixture output path.');
const manifest = JSON.parse(
  await readFile(join(artifact, 'manifest.json'), 'utf8'),
);
const chunks = await Promise.all(
  manifest.chunks.map((_, index) =>
    readFile(
      join(artifact, `chunk-${String(index).padStart(2, '0')}.json`),
      'utf8',
    ),
  ),
);
await writeFile(destination, gzipSync(JSON.stringify({ manifest, chunks })));
console.log(
  `Captured ${manifest.chunks.reduce((sum, chunk) => sum + chunk.rows, 0)} rows.`,
);
