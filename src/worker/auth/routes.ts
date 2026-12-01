import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import * as oauth from 'oauth4webapi';
import { z } from 'zod';
import {
  appOrigin,
  AuthError,
  cookieOptions,
  createSession,
  hash,
  LOGIN_COOKIE,
  SESSION_COOKIE,
  SESSION_SECONDS,
  rateLimit,
  readJson,
  readSession,
  requireOrigin,
  requireSession,
  secretToken,
  verifyTurnstile,
  clientKey,
  type AuthEnv,
} from './security';
import type { AppBindings } from '../app';
import { usernameSchema } from '../../shared/schemas';
import { enrollInActiveCompetitions } from './membership';

// Fixed provider endpoints from Google's discovery metadata; requests cannot select an issuer.
const google: oauth.AuthorizationServer = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
  id_token_signing_alg_values_supported: ['RS256'],
  authorization_response_iss_parameter_supported: true,
};
function config(env: AppBindings) {
  const origin = appOrigin(env);
  if (
    !env.OAUTH_CLIENT_ID ||
    !env.OAUTH_CLIENT_SECRET ||
    !env.TURNSTILE_SITE_KEY ||
    !env.TURNSTILE_SECRET_KEY
  )
    throw new AuthError(
      503,
      'AUTH_NOT_CONFIGURED',
      'Google sign-in is not configured yet.',
    );
  return {
    redirectUri: `${origin.origin}/api/auth/google/callback`,
    client: {
      client_id: env.OAUTH_CLIENT_ID,
      id_token_signed_response_alg: 'RS256',
    } satisfies oauth.Client,
    clientSecret: env.OAUTH_CLIENT_SECRET,
  };
}
const claimsSchema = z.object({
  sub: z.string().min(1).max(255),
  email: z.email().max(320),
  email_verified: z.literal(true),
  name: z.string().min(1).max(150).optional(),
});

async function saveIdentity(
  env: AppBindings,
  identity: z.infer<typeof claimsSchema>,
) {
  const email = identity.email.toLowerCase();
  const name = identity.name ?? email;
  const now = Date.now();
  // Never link identities by email. A conflicting email fails the unique constraint.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users(id,email,display_name,oauth_provider,oauth_subject,created_at,updated_at)
      SELECT ?,?,?,'google',?,?,? WHERE NOT EXISTS(SELECT 1 FROM users WHERE oauth_provider='google' AND oauth_subject=?)`,
    ).bind(
      crypto.randomUUID(),
      email,
      name,
      identity.sub,
      now,
      now,
      identity.sub,
    ),
    env.DB.prepare(
      `UPDATE users SET email=?,display_name=?,updated_at=? WHERE oauth_provider='google' AND oauth_subject=?`,
    ).bind(email, name, now, identity.sub),
  ]);
  const user = await env.DB.prepare(
    "SELECT id FROM users WHERE oauth_provider='google' AND oauth_subject=?",
  )
    .bind(identity.sub)
    .first<{ id: string }>();
  if (!user)
    throw new AuthError(
      503,
      'SIGN_IN_FAILED',
      'Sign-in could not be completed.',
    );
  if (
    env.BOOTSTRAP_ADMIN_SUBJECT &&
    identity.sub === env.BOOTSTRAP_ADMIN_SUBJECT
  ) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO administrator_bootstrap(singleton,user_id,completed_at) SELECT 1,?,? WHERE NOT EXISTS(SELECT 1 FROM administrator_bootstrap) AND NOT EXISTS(SELECT 1 FROM users WHERE role='admin')`,
      ).bind(user.id, now),
      env.DB.prepare(
        `UPDATE users SET role='admin' WHERE id=? AND EXISTS(SELECT 1 FROM administrator_bootstrap WHERE user_id=? AND completed_at=?)`,
      ).bind(user.id, user.id, now),
      env.DB.prepare(
        `UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM administrator_bootstrap WHERE user_id=? AND completed_at=?)`,
      ).bind(now, user.id, user.id, now),
      env.DB.prepare(
        `INSERT INTO audit_logs(id,actor_user_id,action,reason) SELECT 'first-administrator',?,'ADMINISTRATOR_BOOTSTRAPPED','Configured Google subject verified' WHERE EXISTS(SELECT 1 FROM administrator_bootstrap WHERE user_id=?) AND NOT EXISTS(SELECT 1 FROM audit_logs WHERE id='first-administrator')`,
      ).bind(user.id, user.id),
    ]);
  }
  return user.id;
}

export const authRoutes = new Hono<AuthEnv>();
authRoutes.get('/config', (c) => {
  try {
    config(c.env);
    return c.json({
      enabled: true,
      provider: 'google',
      turnstileSiteKey: c.env.TURNSTILE_SITE_KEY,
    });
  } catch {
    return c.json({
      enabled: false,
      provider: 'google',
      turnstileSiteKey: null,
    });
  }
});
authRoutes.get('/me', async (c) => {
  const session = await readSession(c);
  if (!session) return c.json({ user: null, csrfToken: null, expiresAt: null });
  return c.json({
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.display_name,
      username: session.user.username,
      role: session.user.role,
    },
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt,
  });
});
authRoutes.post('/google/start', async (c) => {
  const settings = config(c.env);
  requireOrigin(c);
  await rateLimit(c.env.DB, 'login-start', clientKey(c), 12, 10 * 60000);
  const body = z
    .strictObject({ turnstileToken: z.string().min(1).max(2048) })
    .safeParse(await readJson(c.req.raw));
  if (!body.success)
    throw new AuthError(400, 'INVALID_INPUT', 'Complete account verification.');
  await verifyTurnstile(c.env, body.data.turnstileToken, 'login');
  const state = oauth.generateRandomState(),
    nonce = oauth.generateRandomNonce(),
    verifier = oauth.generateRandomCodeVerifier(),
    browser = secretToken();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      'DELETE FROM oauth_login_attempts WHERE expires_at<=?',
    ).bind(now),
    c.env.DB.prepare(
      'INSERT INTO oauth_login_attempts(state_hash,browser_hash,code_verifier,nonce,expires_at) VALUES(?,?,?,?,?)',
    ).bind(
      await hash(state),
      await hash(browser),
      verifier,
      nonce,
      now + 10 * 60000,
    ),
  ]);
  setCookie(c, LOGIN_COOKIE, browser, { ...cookieOptions, maxAge: 600 });
  const url = new URL(google.authorization_endpoint!);
  url.search = new URLSearchParams({
    client_id: settings.client.client_id,
    redirect_uri: settings.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
  }).toString();
  return c.json({ authorizationUrl: url.href });
});
authRoutes.get('/google/callback', async (c) => {
  try {
    const settings = config(c.env);
    if (new URL(c.req.url).origin !== appOrigin(c.env).origin)
      throw new AuthError(400, 'SIGN_IN_FAILED', 'Invalid callback origin.');
    await rateLimit(c.env.DB, 'login-callback', clientKey(c), 30, 10 * 60000);
    const state = c.req.query('state'),
      browser = getCookie(c, LOGIN_COOKIE);
    if (
      !state ||
      !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      !browser ||
      !/^[A-Za-z0-9_-]{43}$/.test(browser)
    )
      throw new AuthError(400, 'SIGN_IN_FAILED', 'Login attempt is missing.');
    const attempt = await c.env.DB.prepare(
      'DELETE FROM oauth_login_attempts WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING code_verifier,nonce',
    )
      .bind(await hash(state), await hash(browser), Date.now())
      .first<{ code_verifier: string; nonce: string }>();
    if (!attempt)
      throw new AuthError(
        400,
        'SIGN_IN_FAILED',
        'Login attempt expired or was already used.',
      );
    const params = oauth.validateAuthResponse(
      google,
      settings.client,
      new URL(c.req.url),
      state,
    );
    const response = await oauth.authorizationCodeGrantRequest(
      google,
      settings.client,
      oauth.ClientSecretPost(settings.clientSecret),
      params,
      settings.redirectUri,
      attempt.code_verifier,
      { signal: AbortSignal.timeout(10000) },
    );
    const tokens = await oauth.processAuthorizationCodeResponse(
      google,
      settings.client,
      response,
      { expectedNonce: attempt.nonce, requireIdToken: true },
    );
    await oauth.validateApplicationLevelSignature(google, response, {
      signal: AbortSignal.timeout(10000),
    });
    const identity = claimsSchema.parse(
      oauth.getValidatedIdTokenClaims(tokens),
    );
    const userId = await saveIdentity(c.env, identity);
    // Rotate any session already attached to this browser on successful authentication.
    const previous = getCookie(c, SESSION_COOKIE);
    if (previous)
      await c.env.DB.prepare(
        'UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL',
      )
        .bind(Date.now(), await hash(previous))
        .run();
    const session = await createSession(c.env.DB, userId);
    setCookie(c, SESSION_COOKIE, session.token, {
      ...cookieOptions,
      maxAge: SESSION_SECONDS,
    });
    deleteCookie(c, LOGIN_COOKIE, cookieOptions);
    // A registered user lands on their competitions; a new user first
    // chooses a username on the account page (D30).
    const registered = await c.env.DB.prepare(
      'SELECT username FROM users WHERE id=?',
    )
      .bind(userId)
      .first<{ username: string | null }>();
    return c.redirect(registered?.username ? '/competitions' : '/account', 303);
  } catch {
    deleteCookie(c, LOGIN_COOKIE, cookieOptions);
    return c.redirect('/account?login=failed', 303);
  }
});
authRoutes.post('/logout', async (c) => {
  const session = await requireSession(c, true);
  await c.env.DB.prepare(
    'UPDATE sessions SET revoked_at=? WHERE token_hash=? AND user_id=? AND revoked_at IS NULL',
  )
    .bind(Date.now(), session.tokenHash, session.user.id)
    .run();
  deleteCookie(c, SESSION_COOKIE, cookieOptions);
  return c.json({ signedOut: true });
});
authRoutes.post('/username', async (c) => {
  const session = await requireSession(c, true);
  const body = z
    .strictObject({ username: usernameSchema })
    .safeParse(await readJson(c.req.raw));
  if (!body.success)
    throw new AuthError(
      400,
      'INVALID_USERNAME',
      'Use 3 to 20 letters, numbers or underscores, starting with a letter. Some names are reserved.',
    );
  const username = body.data.username;
  if (username === session.user.username) return c.json({ username });
  await rateLimit(
    c.env.DB,
    'username-change',
    session.user.id,
    5,
    24 * 3600000,
  );
  try {
    // The audit entry reads the previous name before the update in one transaction.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO audit_logs(id,actor_user_id,action,reason,details_json)
        SELECT ?,id,'USERNAME_CHANGED','User changed public username',json_object('previous',username,'next',?) FROM users WHERE id=? AND username IS NOT ?`,
      ).bind(crypto.randomUUID(), username, session.user.id, username),
      c.env.DB.prepare(
        'UPDATE users SET username=?,updated_at=? WHERE id=?',
      ).bind(username, Date.now(), session.user.id),
    ]);
  } catch (error) {
    if (String(error).includes('UNIQUE'))
      throw new AuthError(
        409,
        'USERNAME_TAKEN',
        'That username is already taken.',
      );
    throw error;
  }
  // D30: choosing the first username completes registration, so the new
  // account joins every active competition with open enrollment.
  const enrolled = session.user.username
    ? []
    : await enrollInActiveCompetitions(c.env.DB, session.user.id);
  return c.json({ username, enrolled });
});
authRoutes.onError((error, c) =>
  error instanceof AuthError
    ? c.json(
        { error: { code: error.code, message: error.message } },
        error.status,
      )
    : c.json(
        {
          error: {
            code: 'AUTH_UNAVAILABLE',
            message: 'Account service is temporarily unavailable.',
          },
        },
        503,
      ),
);
