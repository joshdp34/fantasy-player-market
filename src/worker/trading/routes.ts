import { Hono } from 'hono';
import { z } from 'zod';
import {
  AuthError,
  readJson,
  requireSession,
  type AuthEnv,
} from '../auth/security';
import {
  tradeExecutionSchema,
  tradePreviewSchema,
} from '../../shared/trading-contract';
import { executeTrade, previewTrade } from './service';
import { cancelOrder, listOrders, orderSchema, placeOrder } from './orders';

export const tradingRoutes = new Hono<AuthEnv>();
tradingRoutes.use('/:competitionId/trades/*', async (c, next) => {
  await requireSession(c, c.req.method === 'POST');
  await next();
});
for (const action of ['preview', 'buy', 'sell'] as const) {
  tradingRoutes.post(`/:competitionId/trades/${action}`, async (c) => {
    const competition = z
      .string()
      .min(1)
      .max(200)
      .safeParse(c.req.param('competitionId'));
    if (!competition.success)
      throw new AuthError(400, 'INVALID_INPUT', 'Invalid competition.');
    const body = await readJson(c.req.raw);
    if (action === 'preview') {
      const parsed = tradePreviewSchema.safeParse(body);
      if (!parsed.success)
        throw new AuthError(
          400,
          'INVALID_INPUT',
          'Provide a player, published price version, side and positive whole-share quantity.',
        );
      return c.json(
        await previewTrade(
          c.env.DB,
          competition.data,
          c.get('session'),
          parsed.data,
        ),
      );
    }
    const parsed = tradeExecutionSchema.safeParse(body);
    if (!parsed.success)
      throw new AuthError(
        400,
        'INVALID_INPUT',
        'Provide a player, published price version, positive whole-share quantity and request key.',
      );
    return c.json(
      await executeTrade(c.env.DB, competition.data, c.get('session'), {
        ...parsed.data,
        side: action === 'buy' ? 'BUY' : 'SELL',
      }),
    );
  });
}
// D28: orders while a week is locked.
tradingRoutes.use('/:competitionId/orders', async (c, next) => {
  await requireSession(c, c.req.method === 'POST');
  await next();
});
tradingRoutes.use('/:competitionId/orders/*', async (c, next) => {
  await requireSession(c, c.req.method === 'POST');
  await next();
});
const competitionParam = z.string().min(1).max(200);
tradingRoutes.get('/:competitionId/orders', async (c) =>
  c.json(
    await listOrders(
      c.env.DB,
      competitionParam.parse(c.req.param('competitionId')),
      c.get('session').user.id,
    ),
  ),
);
tradingRoutes.post('/:competitionId/orders', async (c) => {
  const parsed = orderSchema.safeParse(await readJson(c.req.raw));
  if (!parsed.success)
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'Provide a side, player, positive whole-share quantity and request key.',
    );
  return c.json(
    await placeOrder(
      c.env.DB,
      competitionParam.parse(c.req.param('competitionId')),
      c.get('session'),
      parsed.data,
    ),
  );
});
tradingRoutes.post('/:competitionId/orders/:orderId/cancel', async (c) =>
  c.json(
    await cancelOrder(
      c.env.DB,
      competitionParam.parse(c.req.param('competitionId')),
      c.get('session').user.id,
      competitionParam.parse(c.req.param('orderId')),
    ),
  ),
);
tradingRoutes.onError((error, c) =>
  error instanceof AuthError
    ? c.json(
        { error: { code: error.code, message: error.message } },
        error.status,
      )
    : c.json(
        {
          error: {
            code: 'TRADE_UNAVAILABLE',
            message:
              'The trade could not be confirmed. Retry with the same request key.',
          },
        },
        503,
      ),
);
