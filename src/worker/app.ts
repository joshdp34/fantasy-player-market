import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { importRoutes } from './imports/routes';
import { authRoutes } from './auth/routes';
import { membershipRoutes, adminMembershipRoutes } from './auth/membership';
import { tradingRoutes } from './trading/routes';
import { settlementRoutes } from './settlement/routes';
import { competitionAdminRoutes } from './admin/competitions';
import { publishedMarketRoutes } from './settlement/published';
import { portfolioRoutes } from './portfolio/routes';
import {
  demoMarketResponseSchema,
  healthResponseSchema,
  marketQuerySchema,
  runtimeConfigSchema,
} from '../shared/schemas';

export type AppBindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  DEMO_DATA: string;
  AUTH_BYPASS: string;
  IMPORT_TOKEN?: string;
  MANUAL_IMPORT_TOKEN?: string;
  MANUAL_IMPORT_ACTOR?: string;
  APP_ORIGIN?: string;
  OAUTH_CLIENT_ID?: string;
  OAUTH_CLIENT_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  BOOTSTRAP_ADMIN_SUBJECT?: string;
};

export const app = new Hono<{ Bindings: AppBindings }>();
app.use('*', secureHeaders());
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!runtimeConfigSchema.safeParse(c.env).success) {
    return c.json(
      {
        error: {
          code: 'INVALID_CONFIGURATION',
          message: 'The service is not configured correctly.',
        },
      },
      503,
    );
  }
  await next();
});

app.get('/api/health', async (c) => {
  try {
    const result = await c.env.DB.prepare('SELECT 1 AS ready').first<{
      ready: number;
    }>();
    if (result?.ready !== 1) throw new Error('Database check failed');
    return c.json(
      healthResponseSchema.parse({
        status: 'ok',
        service: 'fpm',
        database: 'ready',
      }),
    );
  } catch {
    return c.json(
      {
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'The service is temporarily unavailable.',
        },
      },
      503,
    );
  }
});

app.get('/api/dev/players', async (c) => {
  if (c.env.ENVIRONMENT !== 'local' || c.env.DEMO_DATA !== 'true')
    return c.notFound();
  const query = marketQuerySchema.safeParse(c.req.query());
  if (!query.success) {
    return c.json(
      { error: { code: 'INVALID_INPUT', message: 'Choose QB, RB, WR or TE.' } },
      400,
    );
  }
  const { demoPlayers } = await import('./fixtures/demo-players');
  const players = query.data.position
    ? demoPlayers.filter((player) => player.position === query.data.position)
    : demoPlayers;
  return c.json(demoMarketResponseSchema.parse({ demo: true, players }));
});

app.route('/api/imports', importRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/competitions', tradingRoutes);
app.route('/api/competitions', portfolioRoutes);
app.route('/api/competitions', publishedMarketRoutes);
app.route('/api/competitions', membershipRoutes);
app.route('/api/admin', settlementRoutes);
app.route('/api/admin', competitionAdminRoutes);
app.route('/api/admin', adminMembershipRoutes);

/** The newest complete weekly import for a league (NFL unless `league` names another). */
app.get('/api/data-status', async (c) => {
  const league = c.req.query('league') ?? 'NFL';
  if (league !== 'NFL' && league !== 'NCAAM')
    return c.json(
      { error: { code: 'INVALID_INPUT', message: 'Unknown league.' } },
      400,
    );
  const row = await c.env.DB.prepare(
    `SELECT i.retrieved_at,i.completed_at,i.manifest_json,r.issues_json
    FROM data_imports i JOIN import_receipts r ON r.import_id=i.id
    WHERE i.status='COMPLETE' AND i.schema_version=? ORDER BY i.completed_at DESC,i.id DESC LIMIT 1`,
  )
    .bind(league === 'NFL' ? 'fpm-nflverse-v1' : 'fpm-hoopr-v1')
    .first<{
      retrieved_at: number;
      completed_at: number;
      manifest_json: string;
      issues_json: string;
    }>();
  if (!row) return c.json({ latest: null });
  const manifest = JSON.parse(row.manifest_json);
  return c.json({
    latest: {
      season: manifest.season,
      week: manifest.week,
      retrievedAt: new Date(row.retrieved_at).toISOString(),
      completedAt: new Date(row.completed_at).toISOString(),
      sourceUpdatedAt: manifest.sources.map(
        (source: { name: string; updatedAt: string | null }) => ({
          name: source.name,
          updatedAt: source.updatedAt,
        }),
      ),
      unresolvedCount: JSON.parse(row.issues_json).length,
    },
  });
});

app.notFound((c) =>
  c.json(
    { error: { code: 'NOT_FOUND', message: 'API route not found.' } },
    404,
  ),
);
app.onError((_error, c) =>
  c.json(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'The request could not be completed.',
      },
    },
    500,
  ),
);
