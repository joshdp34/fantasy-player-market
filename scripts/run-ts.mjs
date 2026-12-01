import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, join, resolve } from 'node:path';
import { build } from 'esbuild';

// Bundles a TypeScript script with esbuild, leaving packages such as
// Miniflare external, and runs it with Node. Usage: node scripts/run-ts.mjs
// scripts/<name>.ts [arguments].
const root = fileURLToPath(new URL('..', import.meta.url));
const entry = resolve(root, process.argv[2] ?? '');
const outfile = join(
  root,
  '.wrangler',
  'script-build',
  basename(entry).replace(/\.ts$/, '.mjs'),
);
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  logLevel: 'warning',
});
const result = spawnSync(
  process.execPath,
  [outfile, ...process.argv.slice(3)],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
