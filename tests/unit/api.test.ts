import { describe, expect, it, vi } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import {
  apiErrorSchema,
  demoMarketResponseSchema,
  healthResponseSchema,
} from '../../src/shared/schemas';

function bindings(overrides: Partial<AppBindings> = {}): AppBindings {
  return {
    ENVIRONMENT: 'local',
    DEMO_DATA: 'true',
    AUTH_BYPASS: 'false',
    DB: {
      prepare: vi.fn(() => ({ first: vi.fn(async () => ({ ready: 1 })) })),
    } as unknown as D1Database,
    ASSETS: { fetch: vi.fn() } as unknown as Fetcher,
    ...overrides,
  };
}

describe('API boundary', () => {
  it('checks D1 before reporting healthy', async () => {
    const env = bindings();
    const response = await app.request('/api/health', {}, env);
    expect(response.status).toBe(200);
    expect(healthResponseSchema.parse(await response.json()).database).toBe(
      'ready',
    );
    expect(env.DB.prepare).toHaveBeenCalledWith('SELECT 1 AS ready');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 503 without exposing database error details', async () => {
    const env = bindings({
      DB: {
        prepare: () => {
          throw new Error('private database detail');
        },
      } as unknown as D1Database,
    });
    const response = await app.request('/api/health', {}, env);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(apiErrorSchema.parse(body).error.code).toBe('DATABASE_UNAVAILABLE');
    expect(JSON.stringify(body)).not.toContain('private database detail');
  });

  it.each(['/api', '/api/missing', '/api/auth/callback'])(
    'returns a JSON 404 for %s',
    async (path) => {
      const response = await app.request(path, {}, bindings());
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain(
        'application/json',
      );
      expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
        'NOT_FOUND',
      );
    },
  );

  it('validates demo query parameters and filters the response', async () => {
    const bad = await app.request(
      '/api/dev/players?position=K',
      {},
      bindings(),
    );
    expect(bad.status).toBe(400);
    const good = await app.request(
      '/api/dev/players?position=QB',
      {},
      bindings(),
    );
    const body = demoMarketResponseSchema.parse(await good.json());
    expect(body.players).toHaveLength(1);
    expect(body.players[0]?.position).toBe('QB');
  });

  it.each(['staging', 'production'])(
    'does not expose demo data in %s',
    async (environment) => {
      const response = await app.request(
        '/api/dev/players',
        {},
        bindings({ ENVIRONMENT: environment, DEMO_DATA: 'false' }),
      );
      expect(response.status).toBe(404);
    },
  );

  it.each([
    { ENVIRONMENT: 'production', DEMO_DATA: 'true' },
    { ENVIRONMENT: 'production', AUTH_BYPASS: 'true', DEMO_DATA: 'false' },
    { ENVIRONMENT: 'unexpected' },
  ])('rejects unsafe runtime configuration: %j', async (settings) => {
    const response = await app.request('/api/health', {}, bindings(settings));
    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      'INVALID_CONFIGURATION',
    );
  });
});
