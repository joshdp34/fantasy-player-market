import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { app, type AppBindings } from '../../src/worker/app';
import {
  createSession,
  hash,
  rateLimit,
  verifyTurnstile,
  type AuthSession,
} from '../../src/worker/auth/security';
import { requireActiveMember } from '../../src/worker/auth/membership';

let runtime: Miniflare;
let db: D1Database;
let directory: string;
let env: AppBindings;
let signingKey: CryptoKey;
let publicKey: JsonWebKey;
const root = resolve('.wrangler/auth-tests');
const actualFetch = globalThis.fetch;
const grants = new Map<
  string,
  {
    nonce: string;
    challenge: string;
    claims: Record<string, unknown>;
    badSignature?: boolean;
  }
>();
const base64 = (data: string | Uint8Array) =>
  Buffer.from(data).toString('base64url');
const run = (sql: string, ...values: (string | number | null)[]) =>
  db
    .prepare(sql)
    .bind(...values)
    .run();
const first = (sql: string, ...values: (string | number | null)[]) =>
  db
    .prepare(sql)
    .bind(...values)
    .first<Record<string, unknown>>();
type Browser = { cookie: string; csrf: string };
function request(
  path: string,
  browser?: Browser,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(
    `http://localhost${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        ...(browser
          ? { Cookie: browser.cookie, 'X-CSRF-Token': browser.csrf }
          : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
function cookie(response: Response, name: string) {
  return (
    response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${name}=`))
      ?.split(';')[0] ?? ''
  );
}

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  signingKey = keys.privateKey;
  publicKey = await crypto.subtle.exportKey('jwk', keys.publicKey);
});
beforeEach(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, 'run-'));
  runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'auth-test',
      modules: true,
      script: 'export default { fetch(){ return new Response("test"); } }',
      compatibilityDate: '2026-11-24',
      d1Databases: { DB: crypto.randomUUID() },
    }),
    resourcePersistencePath: directory,
    isolatedResourcePersistencePath: join(directory, 'isolated'),
    resourceTmpPath: join(directory, 'tmp'),
    enableDevRegistry: false,
    telemetry: { enabled: false },
  });
  db = (await runtime.getD1Database('DB')) as unknown as D1Database;
  for (const file of (await readdir('migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    await db.batch(
      unstable_splitSqlQuery(
        await readFile(join('migrations', file), 'utf8'),
      ).map((sql) => db.prepare(sql)),
    );
  }
  env = {
    DB: db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
    OAUTH_CLIENT_ID: 'client-test',
    OAUTH_CLIENT_SECRET: 'secret-test',
    TURNSTILE_SITE_KEY: 'site-test',
    TURNSTILE_SECRET_KEY: 'turnstile-secret-test',
  };
  grants.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        const body = JSON.parse(String(init?.body)) as {
          response: string;
          secret: string;
        };
        expect(body.secret).toBe(env.TURNSTILE_SECRET_KEY);
        return Response.json({
          success: !body.response.startsWith('invalid'),
          action: body.response.startsWith('join:') ? 'join' : 'login',
          hostname: body.response.startsWith('wronghost')
            ? 'evil.test'
            : 'localhost',
          challenge_ts: new Date().toISOString(),
        });
      }
      if (url === 'https://www.googleapis.com/oauth2/v3/certs')
        return Response.json({
          keys: [{ ...publicKey, kid: 'test-key', alg: 'RS256', use: 'sig' }],
        });
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(String(init?.body));
        const grant = grants.get(body.get('code')!);
        if (!grant)
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        expect(body.get('client_secret')).toBe('secret-test');
        expect(body.get('redirect_uri')).toBe(
          'http://localhost/api/auth/google/callback',
        );
        expect(
          base64(
            new Uint8Array(
              await crypto.subtle.digest(
                'SHA-256',
                new TextEncoder().encode(body.get('code_verifier')!),
              ),
            ),
          ),
        ).toBe(grant.challenge);
        const now = Math.floor(Date.now() / 1000);
        const unsigned = `${base64(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${base64(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'client-test', sub: 'google-alice', email: 'alice@example.test', email_verified: true, name: 'Alice', iat: now, exp: now + 3600, nonce: grant.nonce, ...grant.claims }))}`;
        const signature = new Uint8Array(
          await crypto.subtle.sign(
            'RSASSA-PKCS1-v1_5',
            signingKey,
            new TextEncoder().encode(unsigned),
          ),
        );
        if (grant.badSignature) signature[0] = signature[0]! ^ 255;
        return Response.json({
          access_token: 'provider-access-token',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: `${unsigned}.${base64(signature)}`,
        });
      }
      return actualFetch(input, init);
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await runtime?.dispose();
  if (directory && resolve(directory).startsWith(root + sep))
    await rm(directory, { recursive: true, force: true });
});

async function start(
  claims: Record<string, unknown> = {},
  badSignature = false,
) {
  const response = await request('/api/auth/google/start', undefined, {
    turnstileToken: `login:${crypto.randomUUID()}`,
  });
  expect(response.status).toBe(200);
  const auth = new URL(
    ((await response.json()) as { authorizationUrl: string }).authorizationUrl,
  );
  expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
  const code = crypto.randomUUID();
  grants.set(code, {
    nonce: auth.searchParams.get('nonce')!,
    challenge: auth.searchParams.get('code_challenge')!,
    claims,
    badSignature,
  });
  return {
    cookie: cookie(response, '__Host-fpm_login'),
    csrf: '',
    path: `/api/auth/google/callback?${new URLSearchParams({ code, state: auth.searchParams.get('state')!, iss: 'https://accounts.google.com' })}`,
  };
}
async function login(claims: Record<string, unknown> = {}) {
  const attempt = await start(claims);
  const response = await request(attempt.path, attempt);
  expect(response.headers.get('Location')).toBe('/account');
  const browser = { cookie: cookie(response, '__Host-fpm_session'), csrf: '' };
  const me = (await (await request('/api/auth/me', browser)).json()) as {
    csrfToken: string;
    user: { id: string; role: string };
  };
  browser.csrf = me.csrfToken;
  return { browser, me, response };
}

it('validates signed Google OIDC/PKCE, stores only a session hash, and rejects callback replay', async () => {
  const attempt = await start();
  const response = await request(attempt.path, attempt);
  expect(response.headers.get('Location')).toBe('/account');
  const sessionCookie = cookie(response, '__Host-fpm_session');
  const header = response.headers
    .getSetCookie()
    .find((value) => value.startsWith('__Host-fpm_session='))!;
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
    expect(header).toContain(attribute);
  const session = await first('SELECT * FROM sessions');
  expect(session?.token_hash).toBe(await hash(sessionCookie.split('=')[1]!));
  expect(JSON.stringify(session)).not.toContain(sessionCookie.split('=')[1]);
  expect((await request(attempt.path, attempt)).headers.get('Location')).toBe(
    '/account?login=failed',
  );
  expect(await first('SELECT COUNT(*) AS n FROM users')).toEqual({ n: 1 });
  expect(await first('SELECT role FROM users')).toEqual({ role: 'user' });
  // D30: a registered user (one with a username) lands on Competitions.
  await run("UPDATE users SET username='registered'");
  const again = await start();
  expect((await request(again.path, again)).headers.get('Location')).toBe(
    '/competitions',
  );
});

it.each([
  ['nonce', { nonce: 'wrong' }],
  ['issuer', { iss: 'https://evil.test' }],
  ['audience', { aud: 'another-client' }],
  ['expiry', { exp: 1 }],
  ['verified email', { email_verified: false }],
  ['signature', {}],
] as const)(
  'rejects invalid ID token %s before creating an account',
  async (name, claims) => {
    const attempt = await start(claims, name === 'signature');
    expect((await request(attempt.path, attempt)).headers.get('Location')).toBe(
      '/account?login=failed',
    );
    expect(await first('SELECT COUNT(*) AS n FROM users')).toEqual({ n: 0 });
    expect(await first('SELECT COUNT(*) AS n FROM sessions')).toEqual({ n: 0 });
  },
);

it('binds state to the starting browser and expires incomplete login attempts', async () => {
  const attempt = await start();
  expect((await request(attempt.path)).headers.get('Location')).toContain(
    'failed',
  );
  expect(
    (
      await request(attempt.path.replace('state=', 'wrong='), attempt)
    ).headers.get('Location'),
  ).toContain('failed');
  await run('UPDATE oauth_login_attempts SET expires_at=1');
  expect(
    (await request(attempt.path, attempt)).headers.get('Location'),
  ).toContain('failed');
  expect(await first('SELECT COUNT(*) AS n FROM users')).toEqual({ n: 0 });
});

it('requires same-origin CSRF proof, revokes logout, and rejects expired sessions', async () => {
  const { browser, me } = await login();
  expect(
    (await request('/api/auth/logout', browser, {}, { 'X-CSRF-Token': '' }))
      .status,
  ).toBe(403);
  expect(
    (
      await request(
        '/api/auth/logout',
        browser,
        {},
        { Origin: 'https://evil.test' },
      )
    ).status,
  ).toBe(403);
  expect((await request('/api/auth/logout', browser, {})).status).toBe(200);
  expect(await (await request('/api/auth/me', browser)).json()).toMatchObject({
    user: null,
  });
  const expired = await createSession(
    db,
    me.user.id,
    Date.now() - 8 * 86400000,
  );
  expect(
    await (
      await request('/api/auth/me', {
        cookie: `__Host-fpm_session=${expired.token}`,
        csrf: '',
      })
    ).json(),
  ).toMatchObject({ user: null });
});

it('bootstraps only the configured verified subject once and reads roles on each request', async () => {
  env.BOOTSTRAP_ADMIN_SUBJECT = 'google-admin';
  const alice = await login();
  expect(alice.me.user.role).toBe('user');
  const admin = await login({
    sub: 'google-admin',
    email: 'admin@example.test',
  });
  expect(admin.me.user.role).toBe('admin');
  expect((await request('/api/admin/competitions', alice.browser)).status).toBe(
    403,
  );
  expect((await request('/api/admin/competitions', admin.browser)).status).toBe(
    200,
  );
  await run("UPDATE users SET role='user' WHERE id=?", admin.me.user.id);
  expect((await request('/api/admin/competitions', admin.browser)).status).toBe(
    403,
  );
  expect(
    (await login({ sub: 'google-admin', email: 'admin@example.test' })).me.user
      .role,
  ).toBe('user');
  expect(
    await first('SELECT COUNT(*) AS n FROM administrator_bootstrap'),
  ).toEqual({ n: 1 });
  await expect(run('DELETE FROM administrator_bootstrap')).rejects.toThrow();
});

it('does not link a new Google subject to an existing email', async () => {
  await login();
  const attempt = await start({ sub: 'different-subject' });
  expect(
    (await request(attempt.path, attempt)).headers.get('Location'),
  ).toContain('failed');
  expect(await first('SELECT COUNT(*) AS n FROM users')).toEqual({ n: 1 });
});

it('validates Turnstile hostname/action, prevents replay and enforces an atomic rate limit', async () => {
  await expect(
    verifyTurnstile(env, 'wronghost:token', 'login'),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    verifyTurnstile(env, 'join:token', 'login'),
  ).rejects.toMatchObject({ status: 400 });
  const outcomes = await Promise.allSettled([
    verifyTurnstile(env, 'login:once', 'login'),
    verifyTurnstile(env, 'login:once', 'login'),
  ]);
  expect(
    outcomes.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  const limits = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      rateLimit(db, 'test', 'private-ip', 2, 60000, 120000),
    ),
  );
  expect(limits.filter((result) => result.status === 'fulfilled')).toHaveLength(
    2,
  );
  expect(
    await first(
      "SELECT hits,key_hash FROM auth_rate_limits WHERE scope='test'",
    ),
  ).toEqual({ hits: 2, key_hash: await hash('private-ip') });
});

async function seedMembers() {
  await run(
    `INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,role) VALUES ('admin','admin@example.test','Admin','league_admin','test','admin','admin'),('alice','alice@example.test','Alice Private','alice_fpm','test','alice','user'),('bob','bob@example.test','Bob','bob_fpm','test','bob','user')`,
  );
  await run(
    `INSERT INTO competitions(id,name,season,starts_at,ends_at) VALUES ('a','Season A',2026,1,?),('b','Season B',2026,1,?)`,
    Date.now() + 86400000,
    Date.now() + 86400000,
  );
  await run(
    "INSERT INTO competition_settings(competition_id,version) VALUES ('a',1),('b',1)",
  );
  await run('UPDATE competitions SET active_settings_version=1');
  await run("UPDATE competitions SET status='ACTIVE'");
  const browsers: Record<string, Browser> = {};
  for (const user of ['admin', 'alice', 'bob']) {
    const session = await createSession(db, user);
    browsers[user] = {
      cookie: `__Host-fpm_session=${session.token}`,
      csrf: await hash(`csrf:${session.token}`),
    };
  }
  return browsers as Record<'admin' | 'alice' | 'bob', Browser>;
}
const enrollment = (admin: Browser, enabled: boolean, comp = 'a') =>
  request(`/api/admin/competitions/${comp}/enrollment`, admin, { enabled });
const joinCompetition = (browser: Browser, comp = 'a') =>
  request('/api/competitions/join', browser, {
    competitionId: comp,
    turnstileToken: `join:${crypto.randomUUID()}`,
  });
const setUsername = (browser: Browser, username: string) =>
  request('/api/auth/username', browser, { username });

it('joins an open competition directly with one quoted credit under concurrent retries', async () => {
  const { admin, alice, bob } = await seedMembers();
  expect((await joinCompetition(alice)).status).toBe(404);
  expect((await enrollment(admin, true)).status).toBe(200);
  expect(
    await (await request('/api/competitions/open', alice)).json(),
  ).toMatchObject({
    competitions: [
      {
        id: 'a',
        starting_cash_cents: 1000000,
        starting_cash_method: 'FALLBACK',
        member_status: null,
      },
    ],
  });
  const before = Date.now();
  const responses = await Promise.all([
    joinCompetition(alice),
    joinCompetition(alice),
  ]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  for (const response of responses)
    expect(await response.json()).toEqual({
      status: 'ACTIVE',
      startingCashCents: 1000000,
    });
  const member = await first(
    "SELECT cash_balance_cents,joined_at FROM competition_members WHERE user_id='alice'",
  );
  expect(member?.cash_balance_cents).toBe(1000000);
  expect(Number(member?.joined_at)).toBeGreaterThanOrEqual(before);
  expect(await first('SELECT COUNT(*) AS n FROM cash_ledger')).toEqual({
    n: 1,
  });
  expect(
    await first(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action='MEMBERSHIP_JOINED'",
    ),
  ).toEqual({ n: 1 });
  expect(
    await (await request('/api/competitions/open', alice)).json(),
  ).toMatchObject({ competitions: [{ id: 'a', member_status: 'ACTIVE' }] });
  expect(
    (
      await request('/api/competitions/join', bob, {
        code: 'abcdefghijklmnop',
        turnstileToken: 'join:test',
      })
    ).status,
  ).toBe(400);
  await expect(
    run(
      "INSERT INTO membership_requests(id,competition_id,user_id,requested_at) VALUES('r','a','bob',1)",
    ),
  ).rejects.toThrow(/retired/);
});

it('requires a unique public username before joining and audits changes', async () => {
  const { admin, alice, bob } = await seedMembers();
  await enrollment(admin, true);
  await run(
    "INSERT INTO users(id,email,display_name,oauth_provider,oauth_subject) VALUES('dana','dana@example.test','Dana','test','dana')",
  );
  const dana = await createSession(db, 'dana');
  const browser = {
    cookie: `__Host-fpm_session=${dana.token}`,
    csrf: await hash(`csrf:${dana.token}`),
  };
  expect(await (await joinCompetition(browser)).json()).toMatchObject({
    error: { code: 'USERNAME_REQUIRED' },
  });
  await expect(
    run(
      "INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents) VALUES('m','a','dana',1,1000000)",
    ),
  ).rejects.toThrow(/choose a username/);
  for (const invalid of ['ab', '9lives', 'has space', 'x'.repeat(21), 'Admin'])
    expect((await setUsername(browser, invalid)).status).toBe(400);
  expect(await (await setUsername(browser, 'ALICE_FPM')).json()).toMatchObject({
    error: { code: 'USERNAME_TAKEN' },
  });
  // D30: the first username enrolls the account in active competitions
  // with open enrollment: 'a' is open, 'b' is not.
  expect(await (await setUsername(browser, 'Dana_D')).json()).toEqual({
    username: 'Dana_D',
    enrolled: ['a'],
  });
  expect(
    await first(
      "SELECT reason FROM audit_logs WHERE action='MEMBERSHIP_JOINED' AND actor_user_id='dana'",
    ),
  ).toEqual({ reason: 'Automatic enrollment of a new account' });
  expect(await (await request('/api/auth/me', browser)).json()).toMatchObject({
    user: { username: 'Dana_D' },
  });
  expect((await joinCompetition(browser)).status).toBe(200);
  // Changing an existing username enrolls nobody.
  expect(await (await setUsername(alice, 'alice_two')).json()).toEqual({
    username: 'alice_two',
    enrolled: [],
  });
  expect(
    await first(
      "SELECT details_json FROM audit_logs WHERE action='USERNAME_CHANGED' AND actor_user_id='alice'",
    ),
  ).toEqual({
    details_json: JSON.stringify({ previous: 'alice_fpm', next: 'alice_two' }),
  });
  for (const name of ['alice_c', 'alice_d', 'alice_e', 'alice_f'])
    expect((await setUsername(alice, name)).status).toBe(200);
  expect((await setUsername(alice, 'alice_g')).status).toBe(429);
  await expect(
    run("UPDATE users SET username=NULL WHERE id='bob'"),
  ).rejects.toThrow(/cannot be removed/);
  expect(bob).toBeDefined();
});

it('blocks participant administration, closed or ended enrollment, and isolates portfolios', async () => {
  const { admin, alice, bob } = await seedMembers();
  expect((await enrollment(alice, true)).status).toBe(403);
  expect(
    (
      await request('/api/admin/competitions/a/invitation', admin, {
        enabled: true,
      })
    ).status,
  ).toBe(404);
  await expect(
    run("UPDATE competitions SET join_code_hash='x' WHERE id='a'"),
  ).rejects.toThrow(/retired/);
  await enrollment(admin, true);
  expect((await joinCompetition(alice)).status).toBe(200);
  expect((await joinCompetition(alice, 'b')).status).toBe(404);
  await enrollment(admin, false);
  expect((await joinCompetition(bob)).status).toBe(404);
  await enrollment(admin, true);
  await run("UPDATE competitions SET ends_at=2 WHERE id='a'");
  expect((await joinCompetition(bob)).status).toBe(404);
  expect(
    (await request('/api/competitions/a/my-portfolio', alice)).status,
  ).toBe(200);
  expect((await request('/api/competitions/a/my-portfolio', bob)).status).toBe(
    404,
  );
  expect(
    (await request('/api/competitions/b/my-portfolio', alice)).status,
  ).toBe(404);
  expect(
    (await request('/api/competitions/a/my-portfolio?userId=alice', bob))
      .status,
  ).toBe(400);
  expect(await (await request('/api/competitions', bob)).json()).toEqual({
    memberships: [],
  });
  expect(
    (
      await request('/api/competitions/join', bob, {
        userId: 'alice',
        competitionId: 'a',
        turnstileToken: 'join:test',
      })
    ).status,
  ).toBe(400);
  expect(await first('SELECT COUNT(*) AS n FROM cash_ledger')).toEqual({
    n: 1,
  });
});

it('rolls back membership funding if joining fails midway through its transaction', async () => {
  const { admin, alice } = await seedMembers();
  await enrollment(admin, true);
  await run(
    "CREATE TRIGGER test_failed_join BEFORE INSERT ON audit_logs WHEN NEW.action='MEMBERSHIP_JOINED' BEGIN SELECT RAISE(ABORT,'test failure'); END",
  );
  expect((await joinCompetition(alice)).status).toBe(503);
  expect(await first('SELECT COUNT(*) AS n FROM competition_members')).toEqual({
    n: 0,
  });
  expect(await first('SELECT COUNT(*) AS n FROM cash_ledger')).toEqual({
    n: 0,
  });
});

it('keeps suspended portfolios readable and funded but denies the active-member trade guard', async () => {
  const { admin, alice } = await seedMembers();
  await enrollment(admin, true);
  await joinCompetition(alice);
  const session: AuthSession = {
    user: {
      id: 'alice',
      email: 'alice@example.test',
      display_name: 'Alice',
      username: 'alice_fpm',
      role: 'user',
    },
    csrfToken: '',
    tokenHash: '',
    expiresAt: 0,
  };
  const change = (status: string) =>
    request('/api/admin/competitions/a/members/alice/status', admin, {
      status,
      reason: 'Test suspension policy',
    });
  expect((await change('SUSPENDED')).status).toBe(200);
  expect(
    await (await request('/api/competitions/a/my-portfolio', alice)).json(),
  ).toMatchObject({
    member: { status: 'SUSPENDED', cash_balance_cents: 1000000 },
  });
  await expect(requireActiveMember(db, 'a', session)).rejects.toMatchObject({
    status: 403,
  });
  expect((await change('ACTIVE')).status).toBe(200);
  await expect(requireActiveMember(db, 'a', session)).resolves.toMatchObject({
    status: 'ACTIVE',
  });
  expect(await first('SELECT COUNT(*) AS n FROM cash_ledger')).toEqual({
    n: 1,
  });
});
