import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// `vite build` copies the developer's .dev.vars into the build output, and
// `vite preview` reads it from there. Browser tests run against the settings in
// wrangler.jsonc, so remove those copies after the test build. Local sign-in
// keys must not change what the tests see.
const dist = fileURLToPath(new URL('../dist', import.meta.url));
for (const entry of readdirSync(dist, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  for (const file of readdirSync(join(dist, entry.name)))
    if (file.startsWith('.dev.vars'))
      rmSync(join(dist, entry.name, file), { force: true });
}
