import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseConfig, validateConfig } from '../../scripts/config.mjs';

const readConfig = () =>
  parseConfig(
    readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'),
  );

describe('deployment validation', () => {
  it('accepts JSONC comments and trailing commas but rejects broken configuration', () => {
    expect(parseConfig('{/* config */ "name": "fpm",}')).toEqual({
      name: 'fpm',
    });
    expect(() => parseConfig('{"name":')).toThrow('Invalid Wrangler JSONC');
  });

  it('allows local builds but requires provisioned D1 for deployment', () => {
    expect(validateConfig(readConfig())).toEqual([]);
    const unprovisioned = readConfig();
    delete unprovisioned.env.production.d1_databases[0].database_id;
    expect(validateConfig(unprovisioned, 'production').join(' ')).toContain(
      'real database_id',
    );
    const shared = readConfig();
    shared.env.production.d1_databases[0].database_id =
      '11111111-2222-3333-4444-555555555555';
    shared.env.staging.d1_databases[0].database_id =
      '11111111-2222-3333-4444-555555555555';
    expect(validateConfig(shared, 'production').join(' ')).toContain(
      'different databases',
    );
  });

  it('rejects authentication bypass and demo data before build', () => {
    const config = readConfig();
    config.env.production.vars.AUTH_BYPASS = 'true';
    config.env.production.vars.DEMO_DATA = 'true';
    expect(validateConfig(config)).toHaveLength(2);
  });

  it('rejects deployment of the local environment', () => {
    expect(validateConfig(readConfig(), 'local').join(' ')).toContain(
      'Local configuration cannot be deployed',
    );
  });
});
