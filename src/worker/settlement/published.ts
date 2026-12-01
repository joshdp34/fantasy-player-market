import { Hono } from 'hono';
import { AuthError, requireSession, type AuthEnv } from '../auth/security';
import { z } from 'zod';
import { STAT_NAMES } from '../../shared/engine/scoring';

export const publishedMarketRoutes = new Hono<AuthEnv>();
publishedMarketRoutes.get('/:competitionId/market', async (c) => {
  const session = await requireSession(c, false);
  // One statement pins prices and rankings to the same published version.
  const row = await c.env.DB.prepare(
    `SELECT json_object('competitionId',c.id,'priceVersionId',v.id,'publishedAt',v.published_at,
    'periodId',p.id,'status',CASE WHEN c.status<>'ACTIVE' THEN c.status WHEN c.continuous=1 AND p.status='COMPLETED' THEN 'OFFSEASON' WHEN c.ends_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'COMPLETED' WHEN p.status='OPEN' AND p.opens_at>CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'DRAFT' WHEN p.status='OPEN' AND p.closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'LOCKED' WHEN p.status='OPEN' AND p.schedule_expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'PAUSED' ELSE p.status END,
    'cutoff',p.closes_at,'timeZone','America/Chicago',
    'serverNow',CAST(unixepoch('subsec')*1000 AS INTEGER),'week',p.week,'season',p.season,'scheduleExpiresAt',p.schedule_expires_at,'memberStatus',m.status,
    'pricing',json_object('weights',json_array(s.performance_weight_1,s.performance_weight_2,s.performance_weight_3),'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0),
    'scoring',json(s.fantasy_scoring_json),
    'prices',json((SELECT json_group_array(json_object('playerId',mp.player_id,'priceCents',mp.final_price_cents,'explanation',json(mp.explanation_json),
      'name',a.display_name,'position',a.position,'team',a.team,'playerStatus',a.status,'buyEnabled',cp.buy_enabled*cp.is_tradeable,'sellEnabled',cp.sell_enabled*cp.is_tradeable,
      'rating',mp.performance_rating,'targetDollars',mp.performance_target_dollars,'changePercent',mp.percentage_change,'recentPoints',json_extract(mp.explanation_json,'$.observations[0].fantasyPoints'),
      'closedDemand',CASE WHEN v.kind='SETTLEMENT' THEN mp.net_demand ELSE NULL END,'closedVolume',CASE WHEN v.kind='SETTLEMENT' THEN mp.shares_bought+mp.shares_sold ELSE NULL END,'openingShares',CASE WHEN v.kind='SETTLEMENT' THEN mp.starting_shares_outstanding ELSE NULL END)) FROM market_prices mp JOIN players a ON a.id=mp.player_id JOIN competition_players cp ON cp.competition_id=mp.competition_id AND cp.player_id=mp.player_id WHERE mp.competition_id=c.id AND mp.price_version_id=v.id)),
    'standings',json((SELECT json_group_array(json_object('userId',s.user_id,'totalCents',s.total_portfolio_value_cents,'rank',s.leaderboard_rank)) FROM (SELECT * FROM portfolio_snapshots WHERE competition_id=c.id AND price_version_id=v.id ORDER BY leaderboard_rank,user_id) s))) AS body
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
  return c.json(JSON.parse(row.body));
});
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
    'observations',json((SELECT json_group_array(json_object('observation',json(o.value),'stats',CASE WHEN gs.id IS NULL THEN NULL ELSE json_object(${STAT_NAMES.map((name) => `'${name}',gs.${name}`).join(',')}) END)) FROM json_each(current.explanation_json,'$.observations') o LEFT JOIN player_game_stats gs ON gs.id=json_extract(o.value,'$.revisionId'))),
    'game',json((SELECT g.value FROM schedule_snapshots ss,json_each(ss.body_json,'$.games') g WHERE ss.id=(SELECT id FROM schedule_snapshots WHERE season=p.season ORDER BY retrieved_at DESC,id DESC LIMIT 1) AND json_extract(g.value,'$.week')=p.week AND a.team IN (json_extract(g.value,'$.homeTeam'),json_extract(g.value,'$.awayTeam')) LIMIT 1))) body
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
