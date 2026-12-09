import { Hono } from 'hono';
import { z } from 'zod';
import {
  AuthError,
  readJson,
  requireAdmin,
  requireSession,
  type AuthEnv,
} from '../auth/security';
import {
  outsidePoolBinds,
  outsidePoolPlayed,
  poolFillCandidates,
} from './pool';
import { readPortfolio } from '../portfolio/queries';
import { LIVE_FORMULA_VERSION } from '../../shared/engine/pricing';
import { asLeague, NFL_FINAL_WEEK, positionsFor } from '../settlement/league';
import { lastRegularWeek, latestSchedule } from '../settlement/schedule';
import { listOrders } from '../trading/orders';

/** Continuous competitions have no end time (D17, migration 0011). */
const OPEN_ENDED = 9007199254740991;
const id = z.string().min(1).max(200);
const reason = z.string().trim().min(1).max(500);
const startingCash = {
  percentileBp: z.number().int().min(1).max(10000),
  minimumPopulation: z.number().int().min(1).max(100000),
};

export const competitionAdminRoutes = new Hono<AuthEnv>();
competitionAdminRoutes.use('/competitions/*', async (c, next) => {
  requireAdmin(await requireSession(c, c.req.method !== 'GET'));
  await next();
});
competitionAdminRoutes.use('/competitions', async (c, next) => {
  requireAdmin(await requireSession(c, c.req.method !== 'GET'));
  await next();
});

async function body<T>(request: Request, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success)
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'Check the submitted competition fields.',
    );
  return parsed.data;
}

/** Inserts a guard row whose CHECK fails the whole batch unless `condition` holds. */
function guard(db: D1Database, condition: string, ...values: unknown[]) {
  const key = crypto.randomUUID();
  return {
    statement: db
      .prepare(
        `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN ${condition} THEN 1 ELSE 0 END)`,
      )
      .bind(key, ...values),
    cleanup: db
      .prepare('DELETE FROM market_operation_guards WHERE id=?')
      .bind(key),
  };
}
const isAdmin = `EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')`;

/**
 * Creates a draft competition for one league and season (D27, D33) with
 * settings version 1 and live prices (D32, fpm-v2). An NFL competition ends
 * after its week-18 settlement; an NCAAM one after the last week with
 * regular-season games in the stored schedule, which must exist first.
 * Pricing and trading limits take the published defaults and scoring and
 * rating weights the league's; only the D18 starting-cash percentile and
 * minimum population are chosen here.
 */
competitionAdminRoutes.post('/competitions', async (c) => {
  const input = await body(
    c.req.raw,
    z.strictObject({
      name: z.string().trim().min(3).max(80),
      description: z.string().trim().max(500),
      league: z.enum(['NFL', 'NCAAM']).default('NFL'),
      season: z.number().int().min(2000).max(2100),
      startsAt: z
        .number()
        .int()
        .min(0)
        .max(OPEN_ENDED - 1),
      ...startingCash,
    }),
  );
  const db = c.env.DB,
    actor = c.get('session').user.id,
    league = input.league,
    competitionId = `${league.toLowerCase()}-${input.season}-${crypto.randomUUID().slice(0, 8)}`,
    check = guard(db, isAdmin, actor);
  const existing = await db
    .prepare('SELECT id FROM competitions WHERE league=? AND season=?')
    .bind(league, input.season)
    .first<{ id: string }>();
  if (existing)
    throw new AuthError(
      409,
      'COMPETITION_EXISTS',
      `The ${input.season} ${league} season already has a competition.`,
    );
  let finalWeek = NFL_FINAL_WEEK;
  if (league === 'NCAAM') {
    const schedule = await latestSchedule(db, input.season, league);
    finalWeek = lastRegularWeek(schedule.data);
    if (finalWeek < 1)
      throw new AuthError(
        409,
        'SCHEDULE_REQUIRED',
        'The stored schedule has no regular-season games.',
      );
  }
  await db.batch([
    check.statement,
    db
      .prepare(
        `INSERT INTO competitions(id,name,description,sport,league,season,starts_at,ends_at,continuous,final_week)
        SELECT ?,?,?,sport,league,?,?,?,0,? FROM leagues WHERE league=?`,
      )
      .bind(
        competitionId,
        input.name,
        input.description,
        input.season,
        input.startsAt,
        OPEN_ENDED,
        finalWeek,
        league,
      ),
    db
      .prepare(
        `INSERT INTO competition_settings(competition_id,version,starting_cash_percentile_bp,starting_cash_minimum_population,formula_version,fantasy_scoring_json,performance_weights_json)
        SELECT ?,1,?,?,'${LIVE_FORMULA_VERSION}',scoring_json,weights_json FROM leagues WHERE league=?`,
      )
      .bind(competitionId, input.percentileBp, input.minimumPopulation, league),
    db
      .prepare('UPDATE competitions SET active_settings_version=1 WHERE id=?')
      .bind(competitionId),
    db
      .prepare(
        "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'COMPETITION_CREATED','Administrator created competition',?)",
      )
      .bind(
        `competition-created:${competitionId}`,
        competitionId,
        actor,
        JSON.stringify(input),
      ),
    check.cleanup,
  ]);
  return c.json({ id: competitionId, status: 'DRAFT' }, 201);
});

/** The active settings and every earlier version, newest first. */
competitionAdminRoutes.get(
  '/competitions/:competitionId/settings',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId'));
    const [competition, versions] = await c.env.DB.batch<
      Record<string, unknown>
    >([
      c.env.DB.prepare(
        `SELECT c.id,c.name,c.description,c.league,c.season,c.status,c.continuous,c.starts_at AS startsAt,c.active_settings_version AS activeVersion,
      (SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized,
      (SELECT COUNT(*) FROM competition_players cp WHERE cp.competition_id=c.id) AS poolSize,
      q.method AS quoteMethod,q.starting_cash_cents AS quoteCents
      FROM competitions c LEFT JOIN starting_cash_quotes q ON q.competition_id=c.id WHERE c.id=?`,
      ).bind(competitionId),
      c.env.DB.prepare(
        `SELECT version,created_at AS createdAt,starting_cash_cents AS fallbackCents,starting_cash_percentile_bp AS percentileBp,
      starting_cash_minimum_population AS minimumPopulation,formula_version AS formulaVersion,base_price_cents AS basePriceCents,
      performance_multiplier AS performanceMultiplier,performance_weights_json AS weights,
      smoothing_alpha AS alpha,demand_lambda AS lambda,liquidity_parameter AS liquidity,maximum_weekly_change AS maximumWeeklyChange,
      minimum_price_cents AS minimumPriceCents,maximum_price_cents AS maximumPriceCents,maximum_shares_per_player AS maximumShares,
      maximum_concentration AS maximumConcentration,fantasy_scoring_json AS scoring
      FROM competition_settings WHERE competition_id=? ORDER BY version DESC`,
      ).bind(competitionId),
    ]);
    const row = competition!.results[0];
    if (!row) throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
    return c.json({
      competition: { ...row, initialized: row.initialized === 1 },
      versions: versions!.results.map((v) => ({
        ...v,
        scoring: JSON.parse(String(v.scoring)),
        weights: JSON.parse(String(v.weights)) as number[],
      })),
    });
  },
);

/**
 * Starting-cash changes create a new settings version (D18). Every other value
 * is copied from the active version. Open and settled periods keep the version
 * they froze; new memberships quote from the new version at once.
 */
competitionAdminRoutes.post(
  '/competitions/:competitionId/settings',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId'));
    const input = await body(
      c.req.raw,
      z.strictObject({
        expectedVersion: z.number().int().min(1),
        ...startingCash,
        reason,
      }),
    );
    const db = c.env.DB,
      actor = c.get('session').user.id;
    const current = await db
      .prepare(
        `SELECT c.status,c.active_settings_version AS version,s.starting_cash_percentile_bp AS percentileBp,s.starting_cash_minimum_population AS minimumPopulation
        FROM competitions c JOIN competition_settings s ON s.competition_id=c.id AND s.version=c.active_settings_version WHERE c.id=?`,
      )
      .bind(competitionId)
      .first<{
        status: string;
        version: number;
        percentileBp: number;
        minimumPopulation: number;
      }>();
    if (!current)
      throw new AuthError(404, 'NOT_FOUND', 'Competition settings not found.');
    if (!['DRAFT', 'ACTIVE'].includes(current.status))
      throw new AuthError(
        409,
        'SETTINGS_LOCKED',
        'Settings can change only for a draft or active competition.',
      );
    if (current.version !== input.expectedVersion)
      throw new AuthError(
        409,
        'SETTINGS_CHANGED',
        'The settings changed since you loaded them. Review the current version and try again.',
      );
    if (
      current.percentileBp === input.percentileBp &&
      current.minimumPopulation === input.minimumPopulation
    )
      throw new AuthError(
        409,
        'SETTINGS_UNCHANGED',
        'The new starting-cash settings match the active version.',
      );
    const next = input.expectedVersion + 1,
      check = guard(
        db,
        `${isAdmin} AND EXISTS(SELECT 1 FROM competitions WHERE id=? AND active_settings_version=? AND status IN ('DRAFT','ACTIVE'))
        AND NOT EXISTS(SELECT 1 FROM competition_settings WHERE competition_id=? AND version>?)`,
        actor,
        competitionId,
        input.expectedVersion,
        competitionId,
        input.expectedVersion,
      );
    try {
      await db.batch([
        check.statement,
        db
          .prepare(
            `INSERT INTO competition_settings(competition_id,version,starting_cash_cents,performance_weights_json,
            base_price_cents,performance_multiplier,smoothing_alpha,demand_lambda,liquidity_parameter,maximum_weekly_change,minimum_price_cents,
            maximum_price_cents,maximum_shares_per_player,maximum_concentration,transaction_fee_rate,fantasy_scoring_json,formula_version,
            starting_cash_percentile_bp,starting_cash_minimum_population)
            SELECT competition_id,?,starting_cash_cents,performance_weights_json,
            base_price_cents,performance_multiplier,smoothing_alpha,demand_lambda,liquidity_parameter,maximum_weekly_change,minimum_price_cents,
            maximum_price_cents,maximum_shares_per_player,maximum_concentration,transaction_fee_rate,fantasy_scoring_json,formula_version,?,?
            FROM competition_settings WHERE competition_id=? AND version=?`,
          )
          .bind(
            next,
            input.percentileBp,
            input.minimumPopulation,
            competitionId,
            input.expectedVersion,
          ),
        db
          .prepare(
            'UPDATE competitions SET active_settings_version=? WHERE id=? AND active_settings_version=?',
          )
          .bind(next, competitionId, input.expectedVersion),
        db
          .prepare(
            "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'SETTINGS_CHANGED',?,?)",
          )
          .bind(
            `settings:${competitionId}:${next}`,
            competitionId,
            actor,
            input.reason,
            JSON.stringify({
              previousVersion: input.expectedVersion,
              version: next,
              previous: {
                percentileBp: current.percentileBp,
                minimumPopulation: current.minimumPopulation,
              },
              next: {
                percentileBp: input.percentileBp,
                minimumPopulation: input.minimumPopulation,
              },
            }),
          ),
        check.cleanup,
      ]);
    } catch (error) {
      if (
        error instanceof Error &&
        /market_inputs_current|UNIQUE|append-only/.test(error.message)
      )
        throw new AuthError(
          409,
          'SETTINGS_CHANGED',
          'The settings changed since you loaded them. Review the current version and try again.',
        );
      throw error;
    }
    return c.json({ version: next });
  },
);

/** Draft pool changes. Initialization freezes the pool (D10). */
for (const action of ['add', 'remove'] as const)
  competitionAdminRoutes.post(
    `/competitions/:competitionId/pool/${action}`,
    async (c) => {
      const competitionId = id.parse(c.req.param('competitionId'));
      const input = await body(
        c.req.raw,
        z.strictObject({
          playerIds: z.array(id).min(1).max(250),
        }),
      );
      const playerIds = [...new Set(input.playerIds)];
      const db = c.env.DB,
        actor = c.get('session').user.id;
      const state = await db
        .prepare(
          `SELECT c.status,c.league,(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized FROM competitions c WHERE c.id=?`,
        )
        .bind(competitionId)
        .first<{
          status: string;
          league: string;
          initialized: number | null;
        }>();
      if (!state)
        throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
      if (state.status !== 'DRAFT' || state.initialized)
        throw new AuthError(
          409,
          'POOL_FROZEN',
          'The pool can change only before initialization. Use player additions afterward.',
        );
      const list = JSON.stringify(playerIds);
      const draft = `${isAdmin} AND EXISTS(SELECT 1 FROM competitions c WHERE c.id=? AND c.status='DRAFT' AND c.current_period_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id))`;
      const check =
        action === 'add'
          ? guard(
              db,
              `${draft} AND (SELECT COUNT(*) FROM players p WHERE p.id IN (SELECT value FROM json_each(?)) AND p.league=? AND p.status<>'RELEASED'
              AND p.position IN (${positionsFor(asLeague(state.league))
                .map(() => '?')
                .join(',')}))=?`,
              actor,
              competitionId,
              list,
              state.league,
              ...positionsFor(asLeague(state.league)),
              playerIds.length,
            )
          : guard(db, draft, actor, competitionId);
      try {
        await db.batch([
          check.statement,
          action === 'add'
            ? db
                .prepare(
                  `INSERT INTO competition_players(competition_id,player_id,added_at) SELECT ?,value,? FROM json_each(?)
                  WHERE NOT EXISTS(SELECT 1 FROM competition_players cp WHERE cp.competition_id=? AND cp.player_id=value)`,
                )
                .bind(competitionId, Date.now(), list, competitionId)
            : db
                .prepare(
                  'DELETE FROM competition_players WHERE competition_id=? AND player_id IN (SELECT value FROM json_each(?))',
                )
                .bind(competitionId, list),
          db
            .prepare(
              "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,?,'Administrator changed the draft player pool',?)",
            )
            .bind(
              crypto.randomUUID(),
              competitionId,
              actor,
              action === 'add' ? 'POOL_PLAYERS_ADDED' : 'POOL_PLAYERS_REMOVED',
              JSON.stringify({ playerIds }),
            ),
          check.cleanup,
        ]);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('market_inputs_current')
        )
          throw new AuthError(
            409,
            action === 'add' ? 'PLAYER_INELIGIBLE' : 'POOL_FROZEN',
            action === 'add'
              ? `Every player must be an imported, unreleased ${positionsFor(asLeague(state.league)).join(', ')} in this league, and the competition must still be a draft.`
              : 'The pool can change only before initialization.',
          );
        throw error;
      }
      const count = await db
        .prepare(
          'SELECT COUNT(*) AS n FROM competition_players WHERE competition_id=?',
        )
        .bind(competitionId)
        .first<{ n: number }>();
      return c.json({ poolSize: count!.n });
    },
  );

/**
 * Removes every released player from a draft pool. Imports can release a
 * pooled player after the pool is built (D09, D26); nobody can buy them.
 */
competitionAdminRoutes.post(
  '/competitions/:competitionId/pool/remove-released',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId'));
    await body(c.req.raw, z.strictObject({}));
    const db = c.env.DB,
      actor = c.get('session').user.id;
    const { results } = await db
      .prepare(
        `SELECT cp.player_id AS playerId FROM competition_players cp JOIN players p ON p.id=cp.player_id
        WHERE cp.competition_id=? AND p.status='RELEASED' ORDER BY cp.player_id`,
      )
      .bind(competitionId)
      .all<{ playerId: string }>();
    const playerIds = results.map((r) => r.playerId);
    if (playerIds.length) {
      const list = JSON.stringify(playerIds);
      const check = guard(
        db,
        `${isAdmin} AND EXISTS(SELECT 1 FROM competitions c WHERE c.id=? AND c.status='DRAFT' AND c.current_period_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id))
        AND (SELECT COUNT(*) FROM players p WHERE p.id IN (SELECT value FROM json_each(?)) AND p.status='RELEASED')=?`,
        actor,
        competitionId,
        list,
        playerIds.length,
      );
      try {
        await db.batch([
          check.statement,
          db
            .prepare(
              'DELETE FROM competition_players WHERE competition_id=? AND player_id IN (SELECT value FROM json_each(?))',
            )
            .bind(competitionId, list),
          db
            .prepare(
              "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'POOL_PLAYERS_REMOVED','Administrator removed released players from the draft pool',?)",
            )
            .bind(
              crypto.randomUUID(),
              competitionId,
              actor,
              JSON.stringify({ playerIds, released: true }),
            ),
          check.cleanup,
        ]);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('market_inputs_current')
        )
          throw new AuthError(
            409,
            'POOL_FROZEN',
            'The pool can change only before initialization.',
          );
        throw error;
      }
    }
    const count = await db
      .prepare(
        'SELECT COUNT(*) AS n FROM competition_players WHERE competition_id=?',
      )
      .bind(competitionId)
      .first<{ n: number }>();
    return c.json({ removed: playerIds.length, poolSize: count!.n });
  },
);

/**
 * Read-only view of one member for administrators: their portfolio at the
 * active published prices, their orders and their trades, newest first.
 */
competitionAdminRoutes.get(
  '/competitions/:competitionId/members/:userId/detail',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId')),
      userId = id.parse(c.req.param('userId')),
      db = c.env.DB;
    const member = await db
      .prepare(
        `SELECT m.user_id AS userId,u.username,u.is_sim AS isSim,m.status,m.joined_at AS joinedAt,m.starting_cash_cents AS startingCashCents,m.cash_balance_cents AS cashCents
        FROM competition_members m JOIN users u ON u.id=m.user_id WHERE m.competition_id=? AND m.user_id=?`,
      )
      .bind(competitionId, userId)
      .first();
    if (!member) throw new AuthError(404, 'NOT_FOUND', 'Member not found.');
    let portfolio = null,
      portfolioError: string | null = null;
    try {
      portfolio = await readPortfolio(db, competitionId, userId);
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      portfolioError = error.message;
    }
    const [orders, trades] = await Promise.all([
      listOrders(db, competitionId, userId),
      db
        .prepare(
          `SELECT t.id,t.player_id AS playerId,a.display_name AS name,t.trade_type AS side,t.quantity,t.price_per_share_cents AS priceCents,
          t.total_amount_cents AS amountCents,t.created_at AS executedAt,p.season,p.week
          FROM trades t JOIN players a ON a.id=t.player_id JOIN market_periods p ON p.competition_id=t.competition_id AND p.id=t.market_period_id
          WHERE t.competition_id=? AND t.user_id=? ORDER BY t.created_at DESC,t.id DESC LIMIT 200`,
        )
        .bind(competitionId, userId)
        .all(),
    ]);
    return c.json({
      member,
      portfolio,
      portfolioError,
      orders: orders.orders,
      trades: trades.results,
    });
  },
);

/** D23: players a draft pool fill would add. */
competitionAdminRoutes.get(
  '/competitions/:competitionId/pool/eligible',
  async (c) => {
    const result = await poolFillCandidates(
      c.env.DB,
      id.parse(c.req.param('competitionId')),
    );
    return c.json({
      league: result.competition.league,
      historySeason: result.historySeason,
      missingWeeks: result.missingWeeks,
      candidates: result.candidates,
    });
  },
);

/**
 * D23: adds every eligible player who played in the season before the
 * competition's first season. The server chooses the players and checks each
 * one again inside the transaction.
 */
competitionAdminRoutes.post(
  '/competitions/:competitionId/pool/fill',
  async (c) => {
    const competitionId = id.parse(c.req.param('competitionId'));
    await body(c.req.raw, z.strictObject({}));
    const db = c.env.DB,
      actor = c.get('session').user.id;
    const found = await poolFillCandidates(db, competitionId);
    if (found.competition.status !== 'DRAFT' || found.competition.initialized)
      throw new AuthError(
        409,
        'POOL_FROZEN',
        'The pool can change only before initialization. Use player additions afterward.',
      );
    if (found.missingWeeks.length)
      throw new AuthError(
        409,
        'HISTORY_INCOMPLETE',
        `Import every week of the ${found.historySeason} season first. Missing weeks: ${found.missingWeeks.join(', ')}.`,
      );
    const playerIds = found.candidates.map((p) => p.playerId);
    if (playerIds.length) {
      const list = JSON.stringify(playerIds);
      const check = guard(
        db,
        `${isAdmin} AND EXISTS(SELECT 1 FROM competitions c WHERE c.id=? AND c.status='DRAFT' AND c.current_period_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id))
        AND (SELECT COUNT(*) FROM (${outsidePoolPlayed(found.competition.league)}) e WHERE e.playerId IN (SELECT value FROM json_each(?)))=?`,
        actor,
        competitionId,
        ...outsidePoolBinds(
          found.competition.league,
          found.historySeason,
          competitionId,
        ),
        list,
        playerIds.length,
      );
      try {
        await db.batch([
          check.statement,
          db
            .prepare(
              `INSERT INTO competition_players(competition_id,player_id,added_at) SELECT ?,value,? FROM json_each(?)`,
            )
            .bind(competitionId, Date.now(), list),
          db
            .prepare(
              "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'POOL_FILLED','Administrator filled the draft pool with eligible players (D23, D33)',?)",
            )
            .bind(
              crypto.randomUUID(),
              competitionId,
              actor,
              JSON.stringify({
                historySeason: found.historySeason,
                playerIds,
              }),
            ),
          check.cleanup,
        ]);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('market_inputs_current')
        )
          throw new AuthError(
            409,
            'POOL_CHANGED',
            'The pool or imported data changed while filling. Reload and try again.',
          );
        throw error;
      }
    }
    const count = await db
      .prepare(
        'SELECT COUNT(*) AS n FROM competition_players WHERE competition_id=?',
      )
      .bind(competitionId)
      .first<{ n: number }>();
    return c.json({ added: playerIds.length, poolSize: count!.n });
  },
);

competitionAdminRoutes.onError((error, c) => {
  if (error instanceof AuthError)
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  if (error instanceof z.ZodError)
    return c.json(
      { error: { code: 'INVALID_INPUT', message: 'Check the request.' } },
      400,
    );
  if (error.message.includes('market_inputs_current'))
    return c.json(
      {
        error: {
          code: 'NOT_ALLOWED',
          message: 'The request is no longer allowed. Reload and try again.',
        },
      },
      409,
    );
  return c.json(
    {
      error: {
        code: 'ADMIN_UNAVAILABLE',
        message: 'The competition could not be updated. Try again.',
      },
    },
    503,
  );
});
