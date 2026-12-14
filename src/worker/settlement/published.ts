import { Hono } from 'hono';
import { AuthError, requireSession, type AuthEnv } from '../auth/security';
import { z } from 'zod';
import { STAT_NAMES } from '../../shared/engine/scoring';
import { sportForLeague } from '../../shared/sports';
import {
  LIVE_FORMULA_VERSION,
  livePriceCents,
  type PricingConfig,
} from '../../shared/engine/pricing';
import {
  selectMovers,
  type Ticker,
  type TickerPrice,
} from '../../shared/ticker';
import {
  pricePath,
  type PricePath,
  type PublishedPrice,
  type TradedPeriod,
} from '../../shared/price-path';

export const publishedMarketRoutes = new Hono<AuthEnv>();
publishedMarketRoutes.get('/:competitionId/market', async (c) => {
  const session = await requireSession(c, false);
  const competitionId = c.req.param('competitionId');
  // Hosted D1 cannot build a string of several megabytes, which a basketball
  // pool's prices would need, so prices come back as rows. One batch runs as
  // one transaction, which pins prices and rankings to the same published
  // version. Explanations leave out their observations: player research reads
  // those from the player endpoint.
  const [header, prices] = await c.env.DB.batch<{ body: string }>([
    c.env.DB.prepare(
      `SELECT json_object('competitionId',c.id,'league',c.league,'sport',c.sport,'finalWeek',c.final_week,'priceVersionId',v.id,'publishedAt',v.published_at,
    'periodId',p.id,'status',CASE WHEN c.status<>'ACTIVE' THEN c.status WHEN c.continuous=1 AND p.status='COMPLETED' THEN 'OFFSEASON' WHEN c.ends_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'COMPLETED' WHEN p.status='OPEN' AND p.opens_at>CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'DRAFT' WHEN p.status='OPEN' AND p.closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'LOCKED' WHEN p.status='OPEN' AND p.schedule_expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'PAUSED' ELSE p.status END,
    'cutoff',p.closes_at,'timeZone','America/Chicago',
    'serverNow',CAST(unixepoch('subsec')*1000 AS INTEGER),'week',p.week,'season',p.season,'scheduleExpiresAt',p.schedule_expires_at,'memberStatus',m.status,
    'pricing',json_object('weights',json(s.performance_weights_json),'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0),
    'scoring',json(s.fantasy_scoring_json),'formulaVersion',s.formula_version,
    'standings',json((SELECT json_group_array(json_object('userId',s.user_id,'totalCents',s.total_portfolio_value_cents,'rank',s.leaderboard_rank)) FROM (SELECT * FROM portfolio_snapshots WHERE competition_id=c.id AND price_version_id=v.id ORDER BY leaderboard_rank,user_id) s))) AS body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND m.status IN ('ACTIVE','SUSPENDED')
    JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED'
    JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
    JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version WHERE c.id=?`,
    ).bind(session.user.id, competitionId),
    c.env.DB.prepare(
      `SELECT json_object('playerId',mp.player_id,'priceCents',mp.final_price_cents,'explanation',json_remove(mp.explanation_json,'$.observations'),
      'liveOpening',CASE WHEN s.formula_version='fpm-v2' AND p.opening_price_version_id=v.id THEN COALESCE(oo.quantity,0) END,
      'liveNet',CASE WHEN s.formula_version='fpm-v2' AND p.opening_price_version_id=v.id THEN COALESCE(d.shares_bought-d.shares_sold,0) END,
      'name',a.display_name,'position',a.position,'team',a.team,'teamName',tn.name,'playerStatus',a.status,'buyEnabled',cp.buy_enabled*cp.is_tradeable,'sellEnabled',cp.sell_enabled*cp.is_tradeable,
      'locksAt',COALESCE(pl.locks_at,CASE WHEN p.player_locks_at IS NULL THEN p.closes_at ELSE 0 END),
      'rating',mp.performance_rating,'targetDollars',mp.performance_target_dollars,'changePercent',mp.percentage_change,'recentPoints',json_extract(mp.explanation_json,'$.observations[0].fantasyPoints'),
      'recentGames',json((SELECT json_group_array(json_object('points',json_extract(o.value,'$.fantasyPoints'),'kickoffAt',json_extract(o.value,'$.kickoffAt'))) FROM (SELECT value FROM json_each(mp.explanation_json,'$.observations') ORDER BY key) o)),
      'closedDemand',CASE WHEN v.kind='SETTLEMENT' THEN mp.net_demand ELSE NULL END,'closedVolume',CASE WHEN v.kind='SETTLEMENT' THEN mp.shares_bought+mp.shares_sold ELSE NULL END,'openingShares',CASE WHEN v.kind='SETTLEMENT' THEN mp.starting_shares_outstanding ELSE NULL END) AS body
      FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND m.status IN ('ACTIVE','SUSPENDED')
      JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED'
      JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
      JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version
      JOIN market_prices mp ON mp.competition_id=c.id AND mp.price_version_id=v.id
      JOIN players a ON a.id=mp.player_id JOIN competition_players cp ON cp.competition_id=mp.competition_id AND cp.player_id=mp.player_id
      LEFT JOIN period_opening_ownership oo ON oo.competition_id=mp.competition_id AND oo.market_period_id=p.id AND oo.player_id=mp.player_id
      LEFT JOIN period_player_demand d ON d.competition_id=mp.competition_id AND d.market_period_id=p.id AND d.player_id=mp.player_id
      LEFT JOIN team_names tn ON tn.league=c.league AND tn.team_id=a.team
      LEFT JOIN period_player_locks pl ON pl.competition_id=mp.competition_id AND pl.market_period_id=p.id AND pl.player_id=mp.player_id
      WHERE c.id=? ORDER BY mp.player_id`,
    ).bind(session.user.id, competitionId),
  ]);
  const row = header!.results[0];
  if (!row)
    throw new AuthError(
      404,
      'NOT_FOUND',
      'Published market not found for this membership.',
    );
  return c.json(
    withLivePrices({
      ...JSON.parse(row.body),
      prices: prices!.results.map((price) => JSON.parse(price.body)),
    }),
  );
});

/**
 * The ticker's biggest movers since last week. A small read for every page:
 * current prices and last week's published prices only.
 */
publishedMarketRoutes.get('/:competitionId/ticker', async (c) => {
  const session = await requireSession(c, false);
  const row = await c.env.DB.prepare(
    `SELECT json_object('competitionId',c.id,'league',c.league,'week',p.week,'formulaVersion',s.formula_version,
    'pricing',json_object('weights',json(s.performance_weights_json),'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0),
    'prices',json((SELECT json_group_array(json_object('playerId',mp.player_id,'name',a.display_name,'position',a.position,'team',a.team,
      'priceCents',mp.final_price_cents,'previousCents',COALESCE(mp.previous_price_cents,mp.final_price_cents),
      'liveOpening',CASE WHEN s.formula_version='fpm-v2' AND p.opening_price_version_id=v.id THEN COALESCE(oo.quantity,0) END,
      'liveNet',CASE WHEN s.formula_version='fpm-v2' AND p.opening_price_version_id=v.id THEN COALESCE(d.shares_bought-d.shares_sold,0) END))
      FROM market_prices mp JOIN players a ON a.id=mp.player_id
      LEFT JOIN period_opening_ownership oo ON oo.competition_id=mp.competition_id AND oo.market_period_id=p.id AND oo.player_id=mp.player_id
      LEFT JOIN period_player_demand d ON d.competition_id=mp.competition_id AND d.market_period_id=p.id AND d.player_id=mp.player_id
      WHERE mp.competition_id=c.id AND mp.price_version_id=v.id))) AS body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND m.status IN ('ACTIVE','SUSPENDED')
    JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED'
    JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
    JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version WHERE c.id=?`,
  )
    .bind(session.user.id, c.req.param('competitionId'))
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(
      404,
      'NOT_FOUND',
      'Published market not found for this membership.',
    );
  const body = withLivePrices(
    JSON.parse(row.body) as MarketBody & {
      competitionId: string;
      league: string;
      week: number;
      prices: TickerPrice[];
    },
  );
  const ticker: Ticker = {
    competitionId: body.competitionId,
    week: body.week,
    positions: selectMovers(
      body.prices,
      undefined,
      sportForLeague(body.league).positions,
    ),
  };
  return c.json(ticker);
});

interface MarketBody {
  formulaVersion: string;
  pricing: PricingConfig;
  prices: {
    priceCents: number;
    openingPriceCents?: number;
    liveOpening?: number | null;
    liveNet?: number | null;
  }[];
}
/**
 * D32: priceCents is the live price, and openingPriceCents the published one.
 * Net shares and opening ownership are used here and never sent.
 */
function withLivePrices<T extends MarketBody>(body: T) {
  for (const price of body.prices) {
    const { liveOpening, liveNet } = price;
    delete price.liveOpening;
    delete price.liveNet;
    price.openingPriceCents = price.priceCents;
    if (
      body.formulaVersion === LIVE_FORMULA_VERSION &&
      typeof liveOpening === 'number' &&
      typeof liveNet === 'number'
    )
      price.priceCents = livePriceCents(
        {
          openingPriceCents: price.priceCents,
          netShares: liveNet,
          startingSharesOutstanding: liveOpening,
        },
        body.pricing,
      );
  }
  return body;
}
publishedMarketRoutes.get('/:competitionId/players/:playerId', async (c) => {
  const session = await requireSession(c);
  const query = z
    .strictObject({ priceVersionId: z.string().min(1).max(200).optional() })
    .safeParse(c.req.query());
  if (!query.success)
    throw new AuthError(400, 'INVALID_INPUT', 'Invalid player query.');
  const row = await c.env.DB.prepare(
    `SELECT json_object('playerId',a.id,'priceVersionId',v.id,
    'history',json((SELECT json_group_array(json_object('period',h.period_number,'priceCents',h.final_price_cents,'targetDollars',h.performance_target_dollars,'publishedAt',h.published_at,'explanation',json(h.explanation_json))) FROM (
      SELECT mp.*,pv.published_at,COALESCE(pp.period_number,0) period_number FROM market_prices mp JOIN price_versions pv ON pv.id=mp.price_version_id AND pv.competition_id=mp.competition_id AND pv.status='PUBLISHED' LEFT JOIN market_periods pp ON pp.id=pv.market_period_id AND pp.competition_id=pv.competition_id
      WHERE mp.competition_id=c.id AND mp.player_id=a.id AND (pv.kind='INITIAL' OR (pp.status='COMPLETED' AND pp.period_number<=target.period_number)) ORDER BY COALESCE(pp.period_number,0)) h)),
    'league',c.league,
    'observations',json((SELECT json_group_array(json_object('observation',json(o.value),'stats',CASE WHEN gs.id IS NULL THEN NULL
      WHEN gs.stats_json IS NOT NULL THEN json_patch(gs.stats_json,json_object('minutes',gs.minutes))
      ELSE json_object(${STAT_NAMES.map((name) => `'${name}',gs.${name}`).join(',')}) END)) FROM json_each(current.explanation_json,'$.observations') o LEFT JOIN player_game_stats gs ON gs.id=json_extract(o.value,'$.revisionId'))),
    'teamName',(SELECT name FROM team_names WHERE league=c.league AND team_id=a.team),
    'games',json((SELECT json_group_array(json_patch(game,json_object('homeName',(SELECT name FROM team_names WHERE league=c.league AND team_id=json_extract(game,'$.homeTeam')),'awayName',(SELECT name FROM team_names WHERE league=c.league AND team_id=json_extract(game,'$.awayTeam'))))) FROM (SELECT g.value AS game FROM schedule_snapshots ss,json_each(ss.body_json,'$.games') g WHERE ss.id=(SELECT id FROM schedule_snapshots WHERE league=c.league AND season=p.season ORDER BY retrieved_at DESC,id DESC LIMIT 1) AND json_extract(g.value,'$.week')=p.week AND a.team IN (json_extract(g.value,'$.homeTeam'),json_extract(g.value,'$.awayTeam'))
      ORDER BY json_extract(g.value,'$.kickoffAt') IS NULL,json_extract(g.value,'$.kickoffAt'),json_extract(g.value,'$.id'))))) body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND m.status IN ('ACTIVE','SUSPENDED')
    JOIN price_versions v ON v.competition_id=c.id AND v.id=COALESCE(?,c.active_price_version_id) AND v.status='PUBLISHED'
    LEFT JOIN market_periods target ON target.id=v.market_period_id AND target.competition_id=c.id
    JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id
    JOIN market_prices current ON current.competition_id=c.id AND current.price_version_id=v.id AND current.player_id=? JOIN players a ON a.id=current.player_id WHERE c.id=?`,
  )
    .bind(
      session.user.id,
      query.data.priceVersionId ?? null,
      c.req.param('playerId'),
      c.req.param('competitionId'),
    )
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Published player not found.');
  return c.json(JSON.parse(row.body));
});
/**
 * The player's price over time: each published price, and under fpm-v2 the
 * live price after each trade. Share counts stay on the server.
 */
publishedMarketRoutes.get(
  '/:competitionId/players/:playerId/prices',
  async (c) => {
    const session = await requireSession(c, false);
    const scope = `FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND m.status IN ('ACTIVE','SUSPENDED')`;
    const args = [
      session.user.id,
      c.req.param('playerId'),
      c.req.param('competitionId'),
    ];
    const [published, periods] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT pv.published_at publishedAt,mp.final_price_cents priceCents ${scope}
        JOIN price_versions pv ON pv.competition_id=c.id AND pv.status='PUBLISHED'
        JOIN market_prices mp ON mp.competition_id=c.id AND mp.price_version_id=pv.id AND mp.player_id=?
        WHERE c.id=? ORDER BY pv.published_at,pv.id`,
      ).bind(...args),
      c.env.DB.prepare(
        `SELECT s.formula_version formulaVersion,mp.final_price_cents openingPriceCents,COALESCE(oo.quantity,0) openingShares,
        json_object('weights',json(s.performance_weights_json),'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0) pricing,
        (SELECT json_group_array(json_array(t.created_at,CASE t.trade_type WHEN 'BUY' THEN t.quantity ELSE -t.quantity END))
          FROM (SELECT created_at,trade_type,quantity FROM trades WHERE competition_id=p.competition_id AND market_period_id=p.id AND player_id=mp.player_id ORDER BY created_at,rowid) t) trades
        ${scope}
        JOIN market_periods p ON p.competition_id=c.id
        JOIN price_versions pv ON pv.competition_id=c.id AND pv.id=p.opening_price_version_id AND pv.status='PUBLISHED'
        JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version AND s.formula_version='${LIVE_FORMULA_VERSION}'
        JOIN market_prices mp ON mp.competition_id=c.id AND mp.price_version_id=pv.id AND mp.player_id=?
        LEFT JOIN period_opening_ownership oo ON oo.competition_id=c.id AND oo.market_period_id=p.id AND oo.player_id=mp.player_id
        WHERE c.id=? ORDER BY p.period_number`,
      ).bind(...args),
    ]);
    const prices = published!.results as unknown as PublishedPrice[];
    if (!prices.length)
      throw new AuthError(404, 'NOT_FOUND', 'Published player not found.');
    const traded = (
      periods!.results as {
        formulaVersion: string;
        openingPriceCents: number;
        openingShares: number;
        pricing: string;
        trades: string;
      }[]
    ).map((p): TradedPeriod => ({
      ...p,
      pricing: JSON.parse(p.pricing) as PricingConfig,
      trades: JSON.parse(p.trades) as [number, number][],
    }));
    const body: PricePath = {
      competitionId: c.req.param('competitionId'),
      playerId: c.req.param('playerId'),
      serverNow: Date.now(),
      points: pricePath(prices, traded),
    };
    return c.json(body);
  },
);
publishedMarketRoutes.onError((error, c) =>
  error instanceof AuthError
    ? c.json(
        { error: { code: error.code, message: error.message } },
        error.status,
      )
    : c.json(
        {
          error: {
            code: 'MARKET_UNAVAILABLE',
            message: 'The published market is temporarily unavailable.',
          },
        },
        503,
      ),
);
