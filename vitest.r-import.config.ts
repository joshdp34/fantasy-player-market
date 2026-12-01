import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

process.env.WRANGLER_LOG_PATH = resolve('.wrangler/logs');
process.env.WRANGLER_SEND_METRICS = 'false';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/r-upload/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
