import { readFileSync } from 'node:fs';
import { parseConfig, validateConfig } from './config.mjs';

const config = parseConfig(
  readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
);
const errors = validateConfig(config);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(
  'Hosted configuration: authentication bypass and demo data are disabled.',
);
