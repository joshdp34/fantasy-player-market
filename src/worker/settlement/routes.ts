import { Hono } from 'hono';
import { z } from 'zod';
import {
  AuthError,
  readJson,
  requireAdmin,
  requireSession,
  type AuthEnv,
} from '../auth/security';
import { prepareSettlement, publishSettlement } from './service';
import { prepareInitialization, publishInitialization } from './initialize';
import { changeMarketState } from './lifecycle';
import { openNextSeason } from './season';
import { addMarketPlayer } from './players';
import { marketOverview, marketPlayers } from './overview';
import {
  initializationInputs,
  initializationPreview,
  settlementReview,
} from './review';
import { ImportError } from '../imports/service';
import { additionProposals } from '../admin/pool';
import { fillPendingOrders } from '../trading/orders';

export const settlementRoutes = new Hono<AuthEnv>();
settlementRoutes.use(
  '/competitions/:competitionId/market/*',
  async (c, next) => {
    requireAdmin(await requireSession(c, c.req.method !== 'GET'));
    await next();
  },
);
const id = z.string().min(1).max(200),
  reason = z.string().trim().min(1).max(1000);
settlementRoutes.get(
  '/competitions/:competitionId/market/status',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId'));
    const result = await c.env.DB.batch([
      c.env.DB.prepare(
        'SELECT p.id,p.season,p.week,p.status,p.closes_at,p.schedule_expires_at FROM competitions c JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id WHERE c.id=?',
      ).bind(competitionId),
      c.env.DB.prepare(
        'SELECT id,market_period_id,status,checkpoint_json,input_fingerprint,published_at FROM settlement_runs WHERE competition_id=? ORDER BY rowid DESC LIMIT 20',
      ).bind(competitionId),
      c.env.DB.prepare(
        'SELECT status,checkpoint_json,attempts,updated_at FROM job_checkpoints WHERE competition_id=? ORDER BY updated_at DESC LIMIT 20',
      ).bind(competitionId),
    ]);
    return c.json({
      period: result[0]!.results[0] ?? null,
      previews: result[1]!.results,
      jobs: result[2]!.results,
      timeZone: 'America/Chicago',
    });
  },
);
settlementRoutes.get(
  '/competitions/:competitionId/market/overview',
  async (c) =>
    c.json(
      await marketOverview(c.env.DB, id.parse(c.req.param('competitionId'))),
    ),
);
settlementRoutes.get(
  '/competitions/:competitionId/market/players',
  async (c) => {
    const search = z
      .string()
      .max(50)
      .safeParse(c.req.query('search') ?? '');
    if (!search.success)
      throw new AuthError(
        400,
        'INVALID_INPUT',
        'Search with 50 characters or fewer.',
      );
    return c.json(
      await marketPlayers(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        search.data,
      ),
    );
  },
);
settlementRoutes.get(
  '/competitions/:competitionId/market/proposals',
  async (c) =>
    c.json(
      await additionProposals(c.env.DB, id.parse(c.req.param('competitionId'))),
    ),
);
async function body<T>(request: Request, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success)
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'Check the submitted market fields.',
    );
  return parsed.data;
}
settlementRoutes.get(
  '/competitions/:competitionId/market/initialization',
  async (c) =>
    c.json(
      await initializationInputs(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
      ),
    ),
);
settlementRoutes.get(
  '/competitions/:competitionId/market/initialize/:previewId',
  async (c) =>
    c.json(
      await initializationPreview(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        id.parse(c.req.param('previewId')),
      ),
    ),
);
settlementRoutes.post(
  '/competitions/:competitionId/market/initialize',
  async (c) => {
    const input = await body(
      c.req.raw,
      z.strictObject({
        // The required weeks depend on the league (D24, D33); preparation
        // checks the exact set.
        week: z.number().int().min(1).max(30),
        historyImportIds: z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .min(1)
          .max(60),
        noHistory: z
          .array(
            z.strictObject({
              playerId: id,
              reference: z.url().refine((s) => s.startsWith('https://')),
              reason,
            }),
          )
          .max(250),
      }),
    );
    return c.json(
      await prepareInitialization(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        input,
      ),
    );
  },
);
settlementRoutes.post(
  '/competitions/:competitionId/market/initialize/:previewId/publish',
  async (c) => {
    const input = await body(c.req.raw, z.strictObject({ reason }));
    return c.json(
      await publishInitialization(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        id.parse(c.req.param('previewId')),
        c.get('session').user.id,
        input.reason,
      ),
    );
  },
);
settlementRoutes.post(
  '/competitions/:competitionId/market/prepare',
  async (c) => {
    const input = await body(c.req.raw, z.strictObject({ periodId: id }));
    return c.json(
      await prepareSettlement(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        input.periodId,
      ),
    );
  },
);
settlementRoutes.get(
  '/competitions/:competitionId/market/previews/:previewId',
  async (c) =>
    c.json(
      await settlementReview(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        id.parse(c.req.param('previewId')),
      ),
    ),
);
settlementRoutes.post(
  '/competitions/:competitionId/market/previews/:previewId/publish',
  async (c) => {
    const input = await body(c.req.raw, z.strictObject({ reason }));
    const competitionId = id.parse(c.req.param('competitionId'));
    const published = await publishSettlement(
      c.env.DB,
      competitionId,
      id.parse(c.req.param('previewId')),
      c.get('session').user.id,
      input.reason,
    );
    // D28: orders placed while the week was locked fill at the new prices.
    // A failure here leaves them pending for the next market job.
    const orders = await fillPendingOrders(
      c.env.DB,
      competitionId,
      Date.now(),
      100,
    ).catch(() => null);
    return c.json({ ...published, orders });
  },
);
settlementRoutes.post(
  '/competitions/:competitionId/market/next-season',
  async (c) => {
    const input = await body(
      c.req.raw,
      z.strictObject({ season: z.number().int().min(2000).max(2100), reason }),
    );
    return c.json(
      await openNextSeason(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        input.season,
        c.get('session').user.id,
        input.reason,
      ),
    );
  },
);
settlementRoutes.post(
  '/competitions/:competitionId/market/players',
  async (c) => {
    const input = await body(
      c.req.raw,
      z.strictObject({ playerId: id, reason }),
    );
    return c.json(
      await addMarketPlayer(
        c.env.DB,
        id.parse(c.req.param('competitionId')),
        input.playerId,
        c.get('session').user.id,
        input.reason,
      ),
    );
  },
);
for (const action of ['pause', 'resume'] as const)
  settlementRoutes.post(
    `/competitions/:competitionId/market/${action}`,
    async (c) => {
      const input = await body(c.req.raw, z.strictObject({ reason }));
      return c.json(
        await changeMarketState(
          c.env.DB,
          id.parse(c.req.param('competitionId')),
          c.get('session').user.id,
          action,
          input.reason,
        ),
      );
    },
  );
settlementRoutes.onError((error, c) => {
  if (error instanceof ImportError)
    return c.json(
      { error: { code: 'DATA_NOT_READY', message: error.message } },
      409,
    );
  if (error instanceof AuthError)
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  if (
    error.message.includes('market_inputs_current') ||
    error.message.includes('settlement_lease_current')
  )
    return c.json(
      {
        error: {
          code: 'PREVIEW_CHANGED',
          message:
            'Market inputs or processing ownership changed. Prepare a fresh preview.',
        },
      },
      409,
    );
  return c.json(
    {
      error: {
        code: 'SETTLEMENT_UNAVAILABLE',
        message:
          'Settlement could not complete. Review data readiness and retry preparation.',
      },
    },
    503,
  );
});
