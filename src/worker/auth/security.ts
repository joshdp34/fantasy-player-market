import { getCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { AppBindings } from '../app';

export const SESSION_COOKIE = '__Host-fpm_session';
export const LOGIN_COOKIE = '__Host-fpm_login';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
export const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const,
  path: '/',
};

export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function hash(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
    ),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}
export function secretToken() {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
export function appOrigin(env: AppBindings) {
  let url: URL;
  try {
    url = new URL(env.APP_ORIGIN ?? '');
  } catch {
    throw new AuthError(
      503,
      'AUTH_NOT_CONFIGURED',
      'Sign-in is not configured yet.',
    );
  }
  if (
    url.origin !== env.APP_ORIGIN ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(
        env.ENVIRONMENT === 'local' &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(url.hostname)
      ))
  )
    throw new AuthError(
      503,
      'AUTH_NOT_CONFIGURED',
      'Sign-in origin is not configured correctly.',
    );
  return url;
}
export function requireOrigin(c: Context<AuthEnv>) {
  const origin = appOrigin(c.env).origin;
  if (
    c.req.header('Origin') !== origin ||
    (c.req.header('Sec-Fetch-Site') &&
      !['same-origin', 'none'].includes(c.req.header('Sec-Fetch-Site')!))
  )
    throw new AuthError(
      403,
      'CSRF_REJECTED',
      'Refresh this page and try again.',
    );
}
export async function readJson(request: Request) {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    throw new AuthError(400, 'INVALID_INPUT', 'Use a JSON request.');
  const reader = request.body?.getReader();
  if (!reader)
    throw new AuthError(400, 'INVALID_INPUT', 'Request body is required.');
  const bytes: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new AuthError(413, 'INVALID_INPUT', 'Request is too large.');
    }
    bytes.push(part.value);
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const part of bytes) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
        joined,
      ),
    ) as unknown;
  } catch {
    throw new AuthError(400, 'INVALID_INPUT', 'Request is not valid JSON.');
  }
}

export async function rateLimit(
  db: D1Database,
  scope: string,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
) {
  const window = Math.floor(now / windowMs) * windowMs;
  const result = await db
    .prepare(
      `INSERT INTO auth_rate_limits(scope,key_hash,window_start,hits) VALUES(?,?,?,1)
    ON CONFLICT(scope,key_hash,window_start) DO UPDATE SET hits=hits+1 WHERE hits<? RETURNING hits`,
    )
    .bind(scope, await hash(key), window, limit)
    .first();
  if (!result)
    throw new AuthError(
      429,
      'RATE_LIMITED',
      'Too many attempts. Please try again later.',
    );
  await db
    .prepare('DELETE FROM auth_rate_limits WHERE window_start<?')
    .bind(now - 2 * 24 * 60 * 60 * 1000)
    .run();
}
export function clientKey(c: Context<AuthEnv>) {
  if (c.env.ENVIRONMENT === 'local') return 'local';
  const ip = c.req.header('CF-Connecting-IP');
  if (!ip || ip.length > 64)
    throw new AuthError(
      403,
      'INVALID_REQUEST',
      'Client address is unavailable.',
    );
  return ip;
}

export async function verifyTurnstile(
  env: AppBindings,
  token: string,
  action: 'login' | 'join',
  now = Date.now(),
) {
  if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY)
    throw new AuthError(
      503,
      'AUTH_NOT_CONFIGURED',
      'Account verification is not configured yet.',
    );
  if (!token || token.length > 2048)
    throw new AuthError(
      400,
      'VERIFICATION_FAILED',
      'Complete account verification again.',
    );
  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    challenge_ts?: string;
  };
  try {
    const response = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: env.TURNSTILE_SECRET_KEY,
          response: token,
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) throw new Error('Verification service failed');
    result = await response.json();
  } catch {
    throw new AuthError(
      503,
      'VERIFICATION_UNAVAILABLE',
      'Account verification is temporarily unavailable.',
    );
  }
  const issued = Date.parse(result.challenge_ts ?? '');
  if (
    result.success !== true ||
    result.action !== action ||
    result.hostname !== appOrigin(env).hostname ||
    !Number.isFinite(issued) ||
    issued > now + 30000 ||
    issued < now - 300000
  )
    throw new AuthError(
      400,
      'VERIFICATION_FAILED',
      'Complete account verification again.',
    );
  // Siteverify replay rejection is eventually consistent; this claim is atomic in D1.
  const claimed = await env.DB.prepare(
    `INSERT INTO used_turnstile_tokens(token_hash,expires_at) VALUES(?,?) ON CONFLICT(token_hash) DO NOTHING RETURNING token_hash`,
  )
    .bind(await hash(token), now + 300000)
    .first();
  if (!claimed)
    throw new AuthError(
      400,
      'VERIFICATION_FAILED',
      'Complete account verification again.',
    );
  await env.DB.prepare('DELETE FROM used_turnstile_tokens WHERE expires_at<?')
    .bind(now)
    .run();
}

export interface SessionUser {
  id: string;
  email: string;
  display_name: string;
  /** Public name for rankings (D19); null until the user chooses one. */
  username: string | null;
  role: 'user' | 'admin';
}
export interface AuthSession {
  user: SessionUser;
  tokenHash: string;
  csrfToken: string;
  expiresAt: number;
}
export type AuthEnv = {
  Bindings: AppBindings;
  Variables: { session: AuthSession };
};

export async function createSession(
  db: D1Database,
  userId: string,
  now = Date.now(),
) {
  const token = secretToken();
  const tokenHash = await hash(token);
  const expiresAt = now + SESSION_SECONDS * 1000;
  await db
    .prepare(
      'INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',
    )
    .bind(tokenHash, userId, expiresAt, now)
    .run();
  return { token, tokenHash, expiresAt };
}
export async function readSession(
  c: Context<AuthEnv>,
  now = Date.now(),
): Promise<AuthSession | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = await hash(token);
  const row = await c.env.DB.prepare(
    `SELECT u.id,u.email,u.display_name,u.username,u.role,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>?`,
  )
    .bind(tokenHash, now)
    .first<SessionUser & { expires_at: number }>();
  if (!row) return null;
  return {
    user: {
      id: row.id,
      email: row.email,
      display_name: row.display_name,
      username: row.username,
      role: row.role,
    },
    tokenHash,
    csrfToken: await hash(`csrf:${token}`),
    expiresAt: row.expires_at,
  };
}
export async function requireSession(c: Context<AuthEnv>, write = false) {
  const session = await readSession(c);
  if (!session)
    throw new AuthError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
  if (write) {
    requireOrigin(c);
    if (c.req.header('X-CSRF-Token') !== session.csrfToken)
      throw new AuthError(
        403,
        'CSRF_REJECTED',
        'Refresh this page and try again.',
      );
    await rateLimit(c.env.DB, 'account-write', session.user.id, 60, 60000);
  }
  c.set('session', session);
  return session;
}
export function requireAdmin(session: AuthSession) {
  if (session.user.role !== 'admin')
    throw new AuthError(403, 'FORBIDDEN', 'Administrator access is required.');
}
