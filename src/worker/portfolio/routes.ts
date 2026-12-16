import { Hono } from 'hono';
import { z } from 'zod';
import { AuthError, requireSession, type AuthEnv } from '../auth/security';
import { readPortfolio, readRankings, readableMember } from './queries';
import { exactAmount, cents, percentage } from '../../shared/portfolio';

export const portfolioRoutes = new Hono<AuthEnv>();
const identity = z.string().min(1).max(200);
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'Check the portfolio query parameters.',
    );
  return result.data;
}
async function privateRows(
  db: D1Database,
  competitionId: string,
  userId: string,
  select: string,
  bindings: (string | number | null)[] = [],
) {
  // Authorization and the data read share one statement, including empty results.
  const row = await db
    .prepare(
      `SELECT json((${select})) body FROM competition_members m WHERE m.competition_id=? AND m.user_id=? AND ${readableMember}`,
    )
    .bind(...bindings, competitionId, userId)
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Competition membership not found.');
  return JSON.parse(row.body) as Record<string, unknown>[];
}
portfolioRoutes.get('/:competitionId/portfolio', async (c) => {
  const session = await requireSession(c);
  parse(z.strictObject({}), c.req.query());
  return c.json(
    await readPortfolio(
      c.env.DB,
      parse(identity, c.req.param('competitionId')),
      session.user.id,
    ),
  );
});
portfolioRoutes.get('/:competitionId/portfolio/history', async (c) => {
  const session = await requireSession(c);
  parse(z.strictObject({}), c.req.query());
  const competitionId = parse(identity, c.req.param('competitionId'));
  const rows = await privateRows(
    c.env.DB,
    competitionId,
    session.user.id,
    `SELECT json_group_array(json_object('priceVersionId',s.price_version_id,'period',s.period_number,'week',s.week,'publishedAt',s.published_at,'cashCents',s.cash_balance_cents,'holdingsValueCents',s.holdings_value_cents,'totalCents',s.total_portfolio_value_cents,'startingCashCents',m.starting_cash_cents)) FROM (SELECT ps.*,p.period_number,p.week,v.published_at FROM portfolio_snapshots ps JOIN price_versions v ON v.competition_id=ps.competition_id AND v.id=ps.price_version_id AND v.status='PUBLISHED' JOIN market_periods p ON p.competition_id=v.competition_id AND p.id=v.market_period_id AND p.status='COMPLETED' WHERE ps.competition_id=m.competition_id AND ps.user_id=m.user_id ORDER BY p.period_number) s`,
  );
  return c.json({
    competitionId,
    snapshots: rows.map((row) => ({
      ...row,
      seasonReturnPercent: percentage(
        exactAmount(
          cents(Number(row.totalCents)) - cents(Number(row.startingCashCents)),
        ),
        Number(row.startingCashCents),
      ),
    })),
  });
});
portfolioRoutes.get('/:competitionId/trades', async (c) => {
  const session = await requireSession(c),
    competitionId = parse(identity, c.req.param('competitionId'));
  const query = parse(
    z.strictObject({
      limit: z.coerce.number().int().min(1).max(100).default(50),
      cursor: z.string().max(1000).optional(),
    }),
    c.req.query(),
  );
  let cursor: { time: number; id: string } | null = null;
  if (query.cursor) {
    try {
      cursor = parse(
        z.strictObject({
          time: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
          id: identity,
        }),
        JSON.parse(atob(query.cursor)),
      );
    } catch {
      throw new AuthError(
        400,
        'INVALID_INPUT',
        'Invalid trade history cursor.',
      );
    }
  }
  const rows = await privateRows(
    c.env.DB,
    competitionId,
    session.user.id,
    `SELECT json_group_array(json_object('id',t.id,'playerId',t.player_id,'periodId',t.market_period_id,'priceVersionId',t.price_version_id,'side',t.trade_type,'quantity',t.quantity,'priceCents',t.price_per_share_cents,'amountCents',t.total_amount_cents,'basisDeltaCents',t.cost_basis_delta_cents,'executedAt',t.created_at)) FROM (SELECT * FROM trades WHERE competition_id=m.competition_id AND user_id=m.user_id AND (? IS NULL OR created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?) t`,
    [
      cursor?.time ?? null,
      cursor?.time ?? null,
      cursor?.time ?? null,
      cursor?.id ?? null,
      query.limit + 1,
    ],
  );
  const selected = rows.slice(0, query.limit),
    last = selected.at(-1);
  return c.json({
    competitionId,
    trades: selected.map((row) => ({
      ...row,
      realizedGainCents:
        row.side === 'SELL'
          ? exactAmount(
              cents(Number(row.amountCents)) +
                cents(Number(row.basisDeltaCents)),
            )
          : 0,
    })),
    nextCursor:
      rows.length > query.limit && last
        ? btoa(JSON.stringify({ time: last.executedAt, id: last.id }))
        : null,
  });
});
portfolioRoutes.get('/:competitionId/leaderboard', async (c) => {
  const session = await requireSession(c);
  const query = parse(
    z.strictObject({
      window: z
        .enum(['live', 'season', 'weekly', 'four-week', 'season-to-date'])
        .default('season'),
      priceVersionId: identity.optional(),
    }),
    c.req.query(),
  );
  return c.json(
    await readRankings(
      c.env.DB,
      parse(identity, c.req.param('competitionId')),
      session.user.id,
      query.window,
      query.priceVersionId,
    ),
  );
});
portfolioRoutes.get('/:competitionId/periods/:periodId/activity', async (c) => {
  const session = await requireSession(c);
  parse(z.strictObject({}), c.req.query());
  const competitionId = parse(identity, c.req.param('competitionId')),
    periodId = parse(identity, c.req.param('periodId'));
  const row = await c.env.DB.prepare(
    `SELECT json_object('periodId',p.id,'priceVersionId',v.id,'players',json((SELECT json_group_array(json_object('playerId',mp.player_id,'sharesBought',mp.shares_bought,'sharesSold',mp.shares_sold,'openingShares',mp.starting_shares_outstanding)) FROM market_prices mp WHERE mp.competition_id=c.id AND mp.price_version_id=v.id))) body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND ${readableMember}
    JOIN market_periods p ON p.competition_id=c.id AND p.id=? AND p.status='COMPLETED'
    JOIN price_versions v ON v.competition_id=c.id AND v.market_period_id=p.id AND v.status='PUBLISHED' WHERE c.id=?`,
  )
    .bind(session.user.id, periodId, competitionId)
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(
      404,
      'NOT_FOUND',
      'Published closed-period activity not found.',
    );
  const result = JSON.parse(row.body) as {
    periodId: string;
    priceVersionId: string;
    players: {
      playerId: string;
      sharesBought: number;
      sharesSold: number;
      openingShares: number;
    }[];
  };
  return c.json({
    ...result,
    players: result.players.map((p) => ({
      ...p,
      netShares: exactAmount(cents(p.sharesBought) - cents(p.sharesSold)),
      volumeShares: exactAmount(cents(p.sharesBought) + cents(p.sharesSold)),
    })),
  });
});
portfolioRoutes.onError((error, c) =>
  error instanceof AuthError
    ? c.json(
        { error: { code: error.code, message: error.message } },
        error.status,
      )
    : c.json(
        {
          error: {
            code: 'PORTFOLIO_UNAVAILABLE',
            message: 'Portfolio data is temporarily unavailable.',
          },
        },
        503,
      ),
);
