# Fantasy Player Market

A season-long NFL competition with virtual player shares. The app includes the database, scoring/pricing engine, R importer, Google accounts, transactional trading, weekly settlement and participant screens through step 10. The administrator interface is next in implementation_plan.txt.

## Run locally

Use Node.js 22.12 or newer; this scaffold was checked with Node 24 and npm 11. Install the pinned dependencies with `npm ci`, apply the local schema with `npm run db:migrate`, then run `npm run dev`. Open http://127.0.0.1:5173.

The React frontend and Hono API run together through the Cloudflare Vite plugin. D1 is emulated locally and persists under `.wrangler`. No Cloudflare login or remote database is required for local development.

The default local configuration displays fictional players on the market page. To change local flags, copy `.dev.vars.example` to `.dev.vars`. There is no authentication bypass implementation. `AUTH_BYPASS` must stay `false`.

## Commands

Database commands added in step 3: `npm run db:migrate` applies pending local migrations, `npm run db:migrations` lists them, and `npm run test:db` runs integration tests in disposable D1 instances. `npm run check` now includes that database suite. See docs/DATABASE.md for schema constraints and the internal access boundary.

| Command                | Purpose                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `npm run dev`          | Start the app and local Worker on port 5173                                             |
| `npm run build`        | Validate hosted settings and create the deployable bundle                               |
| `npm run preview`      | Serve the built bundle in the local Workers runtime on port 4173                        |
| `npm run typegen`      | Generate Worker and binding types from Wrangler configuration                           |
| `npm run typecheck`    | Regenerate binding types and check all TypeScript projects                              |
| `npm run lint`         | Lint application code, scripts and tests                                                |
| `npm run format`       | Format scaffold files                                                                   |
| `npm run format:check` | Check formatting                                                                        |
| `npm test`             | Run API, configuration and calculation-engine unit tests                                |
| `npm run test:install` | Install the test Chromium browser into the project cache                                |
| `npm run test:e2e`     | Build and run desktop/mobile Chromium checks against local preview; ignores `.dev.vars` |
| `npm run check`        | Run types, lint, formatting, unit/D1 tests and the build                                |
| `npm run db:check`     | Execute a read-only local D1 connectivity query                                         |
| `npm run db:copy`      | Write and check a hosted-ready SQL copy of local data (docs/DEPLOYMENT.md)              |

Install Chromium with `npm run test:install` before the first browser test run. Browser tests own port 4173; stop an existing preview on that port before running them. Tests use the default local configuration, including demo fixtures. The test runner does not contact production.

The tool wrapper keeps Wrangler logs in `.wrangler/logs` and downloaded test browsers in `node_modules/.cache/ms-playwright`. Both paths are ignored by Git. npm's approved install scripts are pinned for esbuild and workerd in package.json.

## NFL imports

Use R 4.6.1 and `npm run r:setup` to restore the pinned packages. `npm run import:nfl -- --season 2025 --week 1` prepares a local artifact and preview. Uploads require a dedicated import credential; scheduled execution is gated until a hosted endpoint is configured. See docs/IMPORTING.md for upload commands, manual CSV review and GitHub Actions setup. For the routine weekly upload to the hosted site, double-click `Weekly update.cmd`; see docs/WEEKLY_UPDATE.md.

`npm run test:r` checks R mappings and manual CSV errors. `npm run test:r-upload` invokes the R uploader twice against disposable local HTTP/D1 storage. The normal `npm run test:db` suite includes historical-week import and correction tests without requiring R. The market page displays retrieval and source-update times after completed imports.

## Accounts

The `/account` page supports Google login, usernames, open competition joins, administrator enrollment and membership controls, season opening and player additions. Authentication stays disabled until Google and Turnstile are configured. See docs/AUTHENTICATION.md for credentials, the exact callback URI and the explicit first-administrator procedure.

Any signed-in user with a public username can join an open competition (D19). Each member receives one starting credit: $10,000 until 50 members have traded, then the 25th percentile of traded portfolio values (D18). Join time determines future full-period ranking eligibility. Suspended members can read their portfolio; trading requires active membership. Account integration tests use signed test identity tokens and disposable D1 databases. Live provider login still needs configured credentials and a hosted rehearsal.

## Trading

Authenticated POST endpoints under `/api/competitions/:competitionId/trades` provide preview, buy and sell operations. Execution checks current membership and market deadlines in the same transaction as the trade, holdings and ledger writes. Retry keys return the original result and prevent duplicate execution. See docs/TRADING.md for the request contract and approved concentration, cost-basis and release rules.

The local database has no configured live competition. Step 8 provides market initialization, resumable settlement previews and atomic administrator publication. See docs/SETTLEMENT.md for the API and recovery procedures. The participant interface connects preview and confirmation to trading; the account page has administrator screens for creating competitions, starting-cash settings, the draft player pool, initialization, weekly settlement, opening the next season and adding players. See docs/ADMINISTRATION.md. Integration tests exercise real transactions in disposable D1 databases.

## Participant screens

Step 9 adds private portfolio valuation and history, published season/weekly/four-week standings, and completed-period activity queries. All reads enforce competition membership; current-period aggregate demand stays private. See docs/PORTFOLIOS.md for endpoints, D07 baselines and return units.

Join an open competition in Account, then open Competitions or select Open competition. Each competition has a dashboard, filterable market, player research, portfolio history, rankings and a rules calculator. Player pages support trade previews and separate confirmation. Uncertain execution responses retain the original request for safe retry, including after page reload. See docs/PARTICIPANT.md for routes, refresh behavior and recovery.

The public market displays explicitly labeled local fixtures. The public rules calculator works without login and uses the shared pricing engine. Authenticated participant screens need a published competition and configured sign-in. Workers Static Assets handles nested-page reloads. Unknown client routes show a page-not-found screen.

`GET /api/health` checks D1 with `SELECT 1` and returns JSON. A failing database returns 503. Every unknown `/api` route returns a JSON 404, including browser navigation requests; it never falls through to the SPA. The local-only `/api/dev/players` endpoint validates its optional position filter with Zod and returns fictional data without writing any records.

The API rejects unsafe runtime settings, and the build rejects enabled demo data or authentication bypass in hosted configurations. The demo endpoint returns 404 in staging and production. The frontend never accesses D1 directly.

## Environments

wrangler.jsonc defines local, staging and production configurations. Hosted database names are separate, but their database IDs are intentionally absent because resources have not been created. `local-fpm-db` identifies the local emulator only. The deployment script refuses to use it remotely.

`npm run build` uses the local configuration unless `CLOUDFLARE_ENV` is set. For a production-configured build in PowerShell, set `$env:CLOUDFLARE_ENV = 'production'`, run `npm run build`, then remove that variable with `Remove-Item Env:CLOUDFLARE_ENV`. This builds files without deploying.

Use `npm run deploy:staging` or `npm run deploy:production` only during the deployment phase. They require real D1 IDs, reject unsafe settings, build the selected environment and call Wrangler. See docs/DEPLOYMENT.md.

Cloudflare Cron is configured every five minutes to set player locks, lock deadlines, prepare settlement previews and publish them once ready (D35 and D36). The R data and schedule workflows require the endpoint URL, import secret and schedule-enable variable described in docs/IMPORTING.md. Hosted activation remains part of deployment.

## Repository layout

- `src/client`: React routes, styles and browser API calls.
- `src/worker`: Hono routes, Worker entry point and local demo fixtures.
- `src/shared`: Zod request/response contracts and the pure TypeScript scoring/pricing engine.
- `migrations`: numbered schema migrations and integrity triggers.
- `tests/unit`: API, deployment-setting, scoring, history and pricing checks.
- `tests/integration`: fresh local D1 migrations, concurrency and rollback checks.
- `tests/e2e`: browser navigation and real local Worker/D1 checks.
- `tests/fixtures`: the canonical pricing example consumed by engine tests.
- `tests/r` and `tests/r-upload`: R mappings and complete HTTP upload rehearsals.
- `.github/workflows`: the gated scheduled NFL import job.
- `scripts`: configuration validation and tool/deployment runners.
- `docs`: rules, decisions and implementation notes.

Start with docs/GAME_RULES.md, docs/PRICING_MODEL.md and docs/DECISIONS.md for game behavior. docs/DATA_PIPELINE.md records the R ingestion decision. docs/ENGINE.md describes the calculation functions, frozen initialization snapshot and integration requirements for later steps.
