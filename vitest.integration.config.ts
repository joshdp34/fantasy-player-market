import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

process.env.WRANGLER_LOG_PATH = resolve('.wrangler/logs');
process.env.WRANGLER_SEND_METRICS = 'false';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
