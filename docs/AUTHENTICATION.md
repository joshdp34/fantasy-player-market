# Accounts

Step 6 adds Google sign-in, opaque sessions and competition admission. The account page is `/account`. Google and Turnstile credentials must be configured before sign-in is available; local demo data does not authorize accounts or memberships.

## Configure an environment

Set `APP_ORIGIN` to the exact application origin without a trailing slash or path. Hosted origins must use HTTPS. Local development accepts HTTP on localhost or 127.0.0.1, but use localhost for browser sign-in and register that exact hostname and port with Google. Cookies always use Secure, HttpOnly, SameSite=Lax and Path=/, with the `__Host-` prefix; if a local browser refuses Secure cookies on HTTP, use local HTTPS.

Create a Google OAuth client of type Web application. Set its authorized redirect URI to the application origin followed by `/api/auth/google/callback`. Register each environment's exact URI. The application requests only openid, email and profile. Add the intended accounts as test users if the Google consent configuration is in testing mode.

Create a Cloudflare Turnstile widget for the environment's hostname. Set `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Local values belong in ignored `.dev.vars`; hosted secrets belong in Worker secrets for the chosen environment. `APP_ORIGIN`, the client ID and site key can be ordinary Worker variables. Never put the client secret or Turnstile secret in frontend build variables.

The implementation follows [Google's OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect), uses [oauth4webapi](https://github.com/panva/oauth4webapi), and validates [Turnstile responses on the server](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).

## First administrator

1. Configure Google and Turnstile, apply migrations, and sign in with the intended administrator's Google account. It initially has the ordinary user role.
2. Using the operator's Wrangler/D1 access, read that account's `oauth_subject` from `users`, checking its email and `oauth_provider='google'`. The subject must come from this verified sign-in, not from an unverified token or browser input.
3. Configure `BOOTSTRAP_ADMIN_SUBJECT` to that exact subject and sign in again. The bootstrap succeeds only if no administrator and no previous bootstrap record exist. It records an audit event and revokes that account's earlier sessions.
4. Confirm that Membership administration appears on `/account`, then remove the bootstrap variable. Its database record prevents a second bootstrap even if the variable is later restored. Administrator recovery or additional administrator management needs a separate operator procedure; ordinary users cannot promote themselves.

No first-user-wins bootstrap exists. Email collisions never merge distinct Google subjects.

## Login and sessions

`GET /api/auth/config` reports whether sign-in is configured and supplies the public Turnstile site key. `POST /api/auth/google/start` requires an exact same-origin request and a valid login-action Turnstile token. It creates a ten-minute state/nonce/PKCE attempt bound to a separate browser cookie. The callback consumes the attempt once, verifies the issuer, audience, nonce, expiry and RS256 signature, and requires a verified email before storing identity.

Successful login rotates the browser's existing session and redirects only to `/account`. Provider access tokens and ID tokens are not persisted. A session lasts seven days; D1 stores only its SHA-256 hash. `GET /api/auth/me` returns the current identity and a session-bound CSRF token. State-changing account requests require that token in `X-CSRF-Token`, the configured Origin, and a same-origin fetch context when that header is present. `POST /api/auth/logout` revokes the session and clears its cookie. Role checks read the current database role on every request.

Login starts allow 12 attempts per ten-minute client-address bucket; callbacks allow 30. Account writes allow 60 per minute per user; joins allow 10 per hour per user, and username changes five per day. Counters are atomic in D1 and store hashed identifiers. Local development shares one client-address bucket. Turnstile checks the hostname, action and five-minute issue time; an atomic token-hash claim also prevents replay.

## Usernames

D19 shows a public username on rankings, never the Google profile name or email. POST `/api/auth/username` sets or changes it with the session CSRF token. A username has 3 to 20 letters, numbers or underscores and starts with a letter. Uniqueness ignores case, and names that could imply official status (admin, moderator, support, staff, official, system, fpm) are reserved. A user can change it five times per day; each change writes a `USERNAME_CHANGED` audit entry with the previous and new names. Migration 0013 enforces the format, case-insensitive uniqueness, and that a username cannot be removed once set. `GET /api/auth/me` returns it.

## Admission

D19 replaced join codes and administrator approval with open sign-up. Administrators open or close enrollment for a competition on the account page. Competition creation, settings, market initialization, weekly settlement, season opening and player additions are on the same page; see docs/ADMINISTRATION.md and docs/SETTLEMENT.md.

A signed-in user with a username sees open competitions on the account page with the starting cash they would receive now, and joins one with a join-action Turnstile token. One transaction checks enrollment, competition status and end time, inserts the membership with the D18 starting-cash quote, writes the ledger credit and funding record through database triggers, and writes a `MEMBERSHIP_JOINED` audit entry. Concurrent retries return the same membership without a second credit. The database rejects a membership for a user without a username, new membership requests and new join codes. Requests created before migration 0013 remain stored for audit.

Late entrants qualify for season standings. The immutable `joined_at` is the join time. Weekly rankings require one complete period after joining and trailing-four-week rankings four. Closing enrollment, reaching the competition end time, or completing/archiving it prevents new joins.

Suspension keeps the portfolio readable and leaves its cash/holdings in place for subsequent valuations. Reactivation adds no credit. The exported `requireActiveMember` guard denies suspended members; step 7 must also enforce active membership inside the atomic trade transaction. Suspension alone does not disqualify a member from rankings.

## Private API scope

`GET /api/competitions` lists only the signed-in user's memberships. `GET /api/competitions/open` lists competitions open for enrollment with the caller's membership status and current starting-cash quote. `POST /api/competitions/join` accepts `competitionId` and `turnstileToken`. `GET /api/competitions/:competitionId/my-portfolio` derives the user from the session and permits active or suspended membership; it accepts no user-selection query. A missing or withdrawn membership returns 404.

Administrator routes under `/api/admin/competitions` list competitions and members, including each member's username, Google name and email for review. POST `/enrollment` with `enabled` opens or closes enrollment, and POST `/members/:userId/status` suspends or reactivates a member with a reason. Every route checks the server-side administrator role, and enrollment and status changes write audit entries.

## Verification

Integration tests use disposable D1 databases and actual oauth4webapi validation against locally signed RSA ID tokens. Only provider HTTP responses are mocked. Tests cover invalid signatures/claims, state and cookie binding, replay, expiration, CSRF, bootstrap, role changes, Turnstile replay, rate limits, username rules, concurrent joins and transactional rollback. They also check cross-user/cross-competition access and suspended-member access.

Browser tests cover the unconfigured sign-in page through the real local Worker. Account and administrator interaction tests use explicit HTTP fixtures, including a test widget, without contacting Google or Turnstile. Complete a live sign-in/sign-out and admission rehearsal after real credentials are configured; that external-account rehearsal has not been performed yet.

## Automatic enrollment

D30: choosing the first username enrolls the account in every active competition with open enrollment, and the response lists them in `enrolled`. A successful sign-in redirects a registered user to /competitions and a new user to /account.
