import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseConfig, validateConfig } from './config.mjs';

const environment = process.argv[2];
const root = fileURLToPath(new URL('..', import.meta.url));
const config = parseConfig(
  readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
);
const errors = validateConfig(config, environment || 'missing');
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
for (const args of [
  ['scripts/tool.mjs', 'vite', 'build'],
  ['scripts/tool.mjs', 'wrangler', 'deploy'],
]) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_ENV: environment },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
