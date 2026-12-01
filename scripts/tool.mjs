import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const tools = {
  vite: 'node_modules/vite/bin/vite.js',
  wrangler: 'node_modules/wrangler/bin/wrangler.js',
  playwright: 'node_modules/@playwright/test/cli.js',
};
const executable = tools[process.argv[2]];
if (!executable) throw new Error('Expected vite, wrangler or playwright.');
const result = spawnSync(
  process.execPath,
  [join(root, executable), ...process.argv.slice(3)],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      WRANGLER_LOG_PATH: join(root, '.wrangler', 'logs'),
      WRANGLER_SEND_METRICS: 'false',
      PLAYWRIGHT_BROWSERS_PATH: join(
        root,
        'node_modules',
        '.cache',
        'ms-playwright',
      ),
    },
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
