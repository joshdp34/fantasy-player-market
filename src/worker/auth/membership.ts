import { Hono } from 'hono';
import { z } from 'zod';
import { findMember } from '../db/members';
import { readPortfolio } from '../portfolio/queries';
import {
  AuthError,
  rateLimit,
  readJson,
  requireAdmin,
  requireSession,
  verifyTurnstile,
  type AuthEnv,
  type AuthSession,
} from './security';

const identity = z.string().min(1).max(100);
const reason = z.string().trim().min(1).max(500);
const eligible = `c.status IN ('DRAFT','ACTIVE') AND c.ends_at>? AND EXISTS(SELECT 1 FROM competition_enrollment e WHERE e.competition_id=c.id AND e.enabled=1)`;
const adminExists = `EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')`;
/**
 * Enrolls a newly registered user in every active competition whose
 * enrollment is open (D30). Each membership takes the D18 starting-cash quote
 * and writes the same audit entry as a self-service join. Existing
 * memberships, including withdrawn ones, are left alone.
 */
export async function enrollInActiveCompetitions(
  db: D1Database,
  userId: string,
  now = Date.now(),
) {
  const { results } = await db
    .prepare(
      `SELECT c.id FROM competitions c WHERE c.status='ACTIVE' AND c.ends_at>?
      AND EXISTS(SELECT 1 FROM competition_enrollment e WHERE e.competition_id=c.id AND e.enabled=1)
      AND NOT EXISTS(SELECT 1 FROM competition_members m WHERE m.competition_id=c.id AND m.user_id=?) ORDER BY c.id`,
    )
    .bind(now, userId)
    .all<{ id: string }>();
  const joined: string[] = [];
  for (const { id: competitionId } of results) {
    const id = crypto.randomUUID();
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents,joined_at)
            SELECT ?,c.id,?,q.settings_version,q.starting_cash_cents,? FROM competitions c JOIN starting_cash_quotes q ON q.competition_id=c.id
            WHERE c.id=? AND q.starting_cash_cents IS NOT NULL AND c.status='ACTIVE' AND ${eligible}
            AND NOT EXISTS(SELECT 1 FROM competition_members WHERE competition_id=c.id AND user_id=?)`,
          )
          .bind(id, userId, now, competitionId, now, userId),
        db
          .prepare(
            `INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json)
            SELECT ?,competition_id,user_id,'MEMBERSHIP_JOINED','Automatic enrollment of a new account',json_object('startingCashCents',starting_cash_cents)
            FROM competition_members WHERE id=?`,
          )
          .bind(`membership-join:${id}`, id),
      ]);
    } catch {
      // A concurrent join may have created the membership first.
    }
    if (await findMember(db, { competitionId, userId }))
      joined.push(competitionId);
  }
  return joined;
}
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthError(400, 'INVALID_INPUT', 'Check the submitted fields.');
  return result.data;
}
export async function requireActiveMember(
  db: D1Database,
  competitionId: string,
  session: AuthSession,
) {
  const member = await findMember(db, {
    competitionId,
    userId: session.user.id,
  });
  if (!member || member.status !== 'ACTIVE')
    throw new AuthError(
      403,
      'MEMBERSHIP_REQUIRED',
      'Active competition membership is required.',
    );
  return member;
}

export const membershipRoutes = new Hono<AuthEnv>();
membershipRoutes.use('*', async (c, next) => {
  await requireSession(c, c.req.method !== 'GET');
  await next();
});
membershipRoutes.get('/', async (c) => {
  const userId = c.get('session').user.id;
  const memberships = await c.env.DB.prepare(
    `SELECT c.id,c.name,c.sport,c.league,c.season,c.status AS competition_status,m.status,m.cash_balance_cents,m.joined_at FROM competition_members m JOIN competitions c ON c.id=m.competition_id WHERE m.user_id=? ORDER BY c.season DESC,c.name`,
  )
    .bind(userId)
    .all();
  return c.json({ memberships: memberships.results });
});
/** Competitions open for enrollment, with the caller's membership and the
 * starting cash a new member would receive now (D18). */
membershipRoutes.get('/open', async (c) => {
  const result = await c.env.DB.prepare(
    `SELECT c.id,c.name,c.sport,c.league,c.season,c.continuous,q.starting_cash_cents,q.method AS starting_cash_method,m.status AS member_status
    FROM competitions c JOIN starting_cash_quotes q ON q.competition_id=c.id
    LEFT JOIN competition_members m ON m.competition_id=c.id AND m.user_id=?
    WHERE ${eligible} ORDER BY c.sport,c.name`,
  )
    .bind(c.get('session').user.id, Date.now())
    .all();
  return c.json({ competitions: result.results });
});
// D19: a signed-in user with a username joins an open competition directly.
// Membership, the quoted starting credit and the audit entry commit together.
membershipRoutes.post('/join', async (c) => {
  const user = c.get('session').user;
  await rateLimit(c.env.DB, 'join-request', user.id, 10, 60 * 60000);
  const body = parsed(
    z.strictObject({
      competitionId: identity,
      turnstileToken: z.string().min(1).max(2048),
    }),
    await readJson(c.req.raw),
  );
  if (!user.username)
    throw new AuthError(
      409,
      'USERNAME_REQUIRED',
      'Choose a username before joining.',
    );
  await verifyTurnstile(c.env, body.turnstileToken, 'join');
  const scope = { competitionId: body.competitionId, userId: user.id };
  const existing = await findMember(c.env.DB, scope);
  if (existing)
    return c.json({
      status: existing.status,
      startingCashCents: existing.starting_cash_cents,
    });
  const id = crypto.randomUUID(),
    now = Date.now();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents,joined_at)
        SELECT ?,c.id,?,q.settings_version,q.starting_cash_cents,? FROM competitions c JOIN starting_cash_quotes q ON q.competition_id=c.id
        WHERE c.id=? AND q.starting_cash_cents IS NOT NULL AND ${eligible}
        AND NOT EXISTS(SELECT 1 FROM competition_members WHERE competition_id=c.id AND user_id=?)`,
      ).bind(id, user.id, now, body.competitionId, now, user.id),
      c.env.DB.prepare(
        `INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json)
        SELECT ?,competition_id,user_id,'MEMBERSHIP_JOINED','Self-service join',json_object('startingCashCents',starting_cash_cents)
        FROM competition_members WHERE id=?`,
      ).bind(`membership-join:${id}`, id),
    ]);
  } catch (error) {
    // A concurrent retry may have created the membership first.
    if (!(await findMember(c.env.DB, scope))) throw error;
  }
  const member = await findMember(c.env.DB, scope);
  if (!member)
    throw new AuthError(
      404,
      'JOIN_UNAVAILABLE',
      'This competition is not open for enrollment.',
    );
  return c.json({
    status: member.status,
    startingCashCents: member.starting_cash_cents,
  });
});
membershipRoutes.get('/:competitionId/my-portfolio', async (c) => {
  const competitionId = parsed(identity, c.req.param('competitionId'));
  const userId = c.get('session').user.id;
  if (Object.keys(c.req.query()).length)
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'This endpoint reads only your portfolio.',
    );
  const portfolio = await readPortfolio(c.env.DB, competitionId, userId);
  return c.json({
    ...portfolio,
    holdings: portfolio.holdings.map((h) => ({
      ...h,
      player_id: h.playerId,
      total_cost_basis_cents: h.basisCents,
    })),
  });
});

export const adminMembershipRoutes = new Hono<AuthEnv>();
adminMembershipRoutes.use('*', async (c, next) => {
  const session = await requireSession(c, c.req.method !== 'GET');
  requireAdmin(session);
  await next();
});
adminMembershipRoutes.get('/competitions', async (c) => {
  const result = await c.env.DB.prepare(
    `SELECT c.id,c.name,c.season,c.status,c.ends_at,COALESCE(e.enabled,0) AS enrollment_enabled FROM competitions c LEFT JOIN competition_enrollment e ON e.competition_id=c.id ORDER BY c.season DESC,c.name`,
  ).all();
  return c.json({ competitions: result.results });
});
adminMembershipRoutes.get('/competitions/:competitionId/members', async (c) => {
  const competitionId = parsed(identity, c.req.param('competitionId'));
  const members = await c.env.DB.prepare(
    `SELECT m.user_id,u.username,u.display_name,u.email,u.is_sim,m.status,m.joined_at,m.starting_cash_cents FROM competition_members m JOIN users u ON u.id=m.user_id WHERE m.competition_id=? ORDER BY u.username COLLATE NOCASE,u.display_name`,
  )
    .bind(competitionId)
    .all();
  return c.json({ members: members.results });
});
// D19 retires join codes and approval: enrollment is an open/closed switch.
adminMembershipRoutes.post(
  '/competitions/:competitionId/enrollment',
  async (c) => {
    const competitionId = parsed(identity, c.req.param('competitionId'));
    const actor = c.get('session').user.id;
    const now = Date.now();
    const body = parsed(
      z.strictObject({ enabled: z.boolean() }),
      await readJson(c.req.raw),
    );
    const competition = await c.env.DB.prepare(
      "SELECT id FROM competitions WHERE id=? AND status IN ('DRAFT','ACTIVE') AND ends_at>?",
    )
      .bind(competitionId, now)
      .first();
    if (!competition)
      throw new AuthError(
        409,
        'ENROLLMENT_UNAVAILABLE',
        'This competition cannot accept enrollment changes.',
      );
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO competition_enrollment(competition_id,enabled,updated_at,updated_by) SELECT ?,?,?,? WHERE ${adminExists}
      ON CONFLICT(competition_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
      ).bind(competitionId, Number(body.enabled), now, actor, actor),
      c.env.DB.prepare(
        `INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason) SELECT ?,?,?,?,? WHERE ${adminExists}`,
      ).bind(
        crypto.randomUUID(),
        competitionId,
        actor,
        body.enabled ? 'ENROLLMENT_OPENED' : 'ENROLLMENT_CLOSED',
        'Administrator changed competition enrollment',
        actor,
      ),
    ]);
    return c.json({ enabled: body.enabled });
  },
);
adminMembershipRoutes.post(
  '/competitions/:competitionId/members/:userId/status',
  async (c) => {
    const competitionId = parsed(identity, c.req.param('competitionId'));
    const userId = parsed(identity, c.req.param('userId'));
    const actor = c.get('session').user.id;
    const body = parsed(
      z.strictObject({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason }),
      await readJson(c.req.raw),
    );
    const member = await findMember(c.env.DB, { competitionId, userId });
    if (!member || member.status === 'WITHDRAWN')
      throw new AuthError(404, 'NOT_FOUND', 'Membership not found.');
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json)
      SELECT ?,competition_id,?,'MEMBERSHIP_STATUS_CHANGED',?,json_object('userId',user_id,'previous',status,'next',?) FROM competition_members WHERE competition_id=? AND user_id=? AND status<>? AND status IN ('ACTIVE','SUSPENDED') AND ${adminExists}`,
      ).bind(
        crypto.randomUUID(),
        actor,
        body.reason,
        body.status,
        competitionId,
        userId,
        body.status,
        actor,
      ),
      c.env.DB.prepare(
        `UPDATE competition_members SET status=? WHERE competition_id=? AND user_id=? AND status IN ('ACTIVE','SUSPENDED') AND ${adminExists}`,
      ).bind(body.status, competitionId, userId, actor),
    ]);
    return c.json({
      status: (await findMember(c.env.DB, { competitionId, userId }))!.status,
    });
  },
);
for (const routes of [membershipRoutes, adminMembershipRoutes])
  routes.onError((error, c) =>
    error instanceof AuthError
      ? c.json(
          { error: { code: error.code, message: error.message } },
          error.status,
        )
      : c.json(
          {
            error: {
              code: 'MEMBERSHIP_UNAVAILABLE',
              message: 'Membership service is temporarily unavailable.',
            },
          },
          503,
        ),
  );
