# Deployment setup

Step 2 prepares configuration and build commands; step 3 adds local database migrations. No hosted resources have been created or deployed.

## Local development

Use `npm ci`, `npm run db:migrate`, then `npm run dev`. The local database binding is `DB`; its emulator identifier is `local-fpm-db`. Run `npm run db:check` to check connectivity and `npm run db:migrations` to list pending migrations. The schema and integrity checks are documented in docs/DATABASE.md.

Keep local overrides in `.dev.vars`, using `.dev.vars.example` as the nonsecret template. Keep frontend build settings in ignored environment files when needed. Never place secrets in variables prefixed with `VITE_`, which are available to client code.

## Hosted setup during step 13

Create separate D1 databases named `fpm-staging` and `fpm-production` through Wrangler when deployment is requested. Add each returned database ID to its own environment in wrangler.jsonc. IDs identify resources and are not secrets. The local emulator identifier must not be used for a hosted database.

Configure Google OAuth, Turnstile and import secrets for each environment. docs/AUTHENTICATION.md describes the exact callback, origin settings and one-time administrator bootstrap. Account integration is implemented; live provider verification still requires these credentials. Each environment requires its own credentials and callbacks.

Run the full checks, apply the reviewed schema migrations to the selected environment, then use `npm run deploy:staging`. Complete the operating rehearsal before `npm run deploy:production`. These commands validate settings before building. Missing database IDs, a shared staging/production database, enabled demo data or authentication bypass abort deployment.

Validation reads Wrangler's JSONC format, including comments and trailing commas, and rejects malformed configuration before building or deploying.

## Copying local data to a hosted database

`npm run db:copy` writes `.wrangler/copy/fpm-copy.sql` from the local database, which must have every migration applied. It stops if any value or row exceeds D1's 2 MB limit. The file creates tables, then rows, then indexes, views and triggers, so ledger, funding and immutability triggers do not fire while rows load. Rowids are kept. Values that would make a statement longer than 90 KB are staged in pieces in a temporary table. Sessions, sign-in attempts, rate limits, Turnstile claims and operation guards are left out, so everyone signs in again.

Hosted D1 can commit an import in several transactions, so deferred foreign keys do not cover the load. Parent tables are written before the tables that point at them. Where tables point at each other, a nullable pointer column that no other table references loads as NULL, and an UPDATE after the rows sets it; today that is the current price version, period and settings on `competitions`.

After writing the file, the script loads it into an empty in-memory database one statement at a time, so each foreign key is checked as its row loads, and compares the schema, every row and value type, foreign keys, integrity and the cash and holdings reconciliation views. Load it into a new, empty hosted database with `npx wrangler d1 execute fpm-production --remote --env production --file .wrangler/copy/fpm-copy.sql`. Do not apply migrations to that database first: the copy includes the migration history, so `wrangler d1 migrations list` reports nothing pending afterward. The file contains account emails, so keep it out of shared locations and delete it after loading.

## Schema changes on the hosted database

Apply new migrations to the hosted database before deploying code that uses them: `npx wrangler d1 migrations apply fpm-production --remote --env production`, then `npm run deploy:production`. Migration 0018 rebuilds the trades table and creates `period_player_demand`; the code before it still works against the new schema, but the code after it does not work without it. List pending files first with `npx wrangler d1 migrations list fpm-production --remote --env production`.

## Assets and API routing

Vite builds the React assets and Worker together. Workers Static Assets handles SPA paths. `/api` and `/api/*` run through the Worker first, including navigation requests and future authentication callbacks. Unknown API paths return JSON 404 responses.

Vite generates `.wrangler/deploy/config.json`, which points Wrangler to the built environment's configuration. The deployment script always builds the selected environment immediately before deploying. Avoid deploying an old output directory manually.

## Scheduled processing

Cron triggers run every five minutes after deployment. The handler refreshes deadlines and player locks, reopens a week paused by a stale schedule once a fresh one arrives (D38), resumes bounded settlement preparation, and publishes a ready preview once its publication time comes (D36). Preparation waits for an import of the locked week, then repeats after new imports or schedules, or hourly. Set `SCHEDULE_DISPATCH_TOKEN` with `npx wrangler secret put SCHEDULE_DISPATCH_TOKEN --env production` so the market job starts the schedule workflow; the token expires on the date chosen when it was created. Check row reads with `npx wrangler d1 insights fpm-production --sort-type sum --sort-by reads`. The R schedule workflow uses the existing `FPM_IMPORT_ENABLED` gate and import credential, with `FPM_SEASON` set explicitly. For an active NCAAM competition the market job also starts `hoopr-schedule.yml` and passes the competition's season as a workflow input; it uses the same token, gate and import credential. See docs/SETTLEMENT.md for freshness, review and recovery procedures.

Step 5 provides `.github/workflows/nflverse-import.yml` and the `/api/imports` upload protocol. Configure distinct `IMPORT_TOKEN` and `MANUAL_IMPORT_TOKEN` Worker secrets plus `MANUAL_IMPORT_ACTOR` for the manual credential's owner. In GitHub, configure `FPM_IMPORT_URL`, secret `FPM_IMPORT_TOKEN`, and `FPM_IMPORT_ENABLED=true` only after deploying and checking the endpoint. Keep the manual credential out of the scheduled workflow. See docs/IMPORTING.md for rehearsal and activation commands. Direct database access and price publication are outside the import credential's scope.
