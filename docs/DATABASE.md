# Database

Ten forward-only SQL migrations define the competition schema, import storage, account admission, trade execution and settlement. Integration tests use disposable databases; the development database contains no seeded participants or NFL data. The frontend's fictional sample market is separate from competition storage.

## Apply locally

Run `npm run db:migrate` to apply pending migrations to `fpm-local`. Run `npm run db:migrations` to list remaining migrations. Both commands explicitly use `--local`; neither can apply migrations to staging or production. Wrangler records applied filenames in `d1_migrations`, so running the apply command again skips completed migrations.

Existing local state is updated in place. Do not reset `.wrangler` or delete a database to apply an ordinary migration. After a migration is applied, write a new numbered file for subsequent schema changes. Hosted migration execution remains part of deployment work.

## Schema groups

| Group           | Tables                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------- |
| Identity        | users, sessions                                                                              |
| Competition     | competitions, competition_settings, competition_members, competition_players                 |
| Source data     | players, games, data_imports, player_game_stats                                              |
| Weekly market   | market_periods, period_opening_ownership                                                     |
| Settlement      | settlement_runs, price_versions, market_prices, settlement_observations, portfolio_snapshots |
| Account history | trades, cash_ledger, holdings                                                                |
| Operations      | job_checkpoints, audit_logs                                                                  |

`0001_identity_and_settings.sql` creates identity, competitions, configuration snapshots and memberships. `0002_market_and_source_data.sql` adds NFL records and versioned markets. `0003_accounts_and_audit.sql` adds the account records and reconciliation views. `0004_integrity_guards.sql` adds triggers for funding and immutability.

`0005_import_pipeline.sql` adds import_chunks, import_records and import_receipts, bringing the application table count to 25. Chunks hold checksum-verified uploads; records retain immutable per-player source/game snapshots; receipts retain credential ownership and readiness issues. Import completion writes normalized statistics and metadata in one D1 batch. History reads require a completed import and resolved evidence for every requested competition player. See docs/IMPORTING.md for the API and retry behavior.

All application tables use SQLite STRICT typing. Executable amounts are integer cents, with checks against negative balances and JavaScript's exact integer limit. Holding and trade quantities must be integers. Price calculation intermediates use REAL columns with dollar units in their names; they are not executable prices. UTC timestamps are integer milliseconds, with database defaults at one-second precision. Identifiers are opaque text values.

`0006_authentication.sql` adds OAuth login attempts, rate counters, consumed Turnstile tokens and the immutable administrator bootstrap receipt. `0007_membership_admission.sql` adds enrollment configuration and auditable membership requests, bringing the count to 31 application tables at that migration. Request identity and final review decisions cannot be rewritten; pending requests have no funded membership. See docs/AUTHENTICATION.md.

`0008_trade_execution.sql` adds `trade_execution_guards` and separate buy/sell eligibility columns on competition_players, bringing the count to 32 at that migration. A failed snapshot or deadline check violates a named constraint to abort the entire trade batch. Successful batches remove their guard row before commit. See docs/TRADING.md.

`0019_sports.sql` (D33) adds `leagues` and `league_positions`, which hold each league's sport, provider, scoring statistics, default rating weights and positions: NFL with QB, RB, WR and TE, and NCAAM with G, F and C. They change only by migration, and a database test checks them against `src/shared/sports.ts`. A competition's league and sport must be a known pair and cannot change. `competitions.final_week` (default 18) is the last regular-season week; it cannot be set below a week that already has a period. `competition_settings.performance_weights_json` replaces the three weight columns with an array, newest first; existing rows kept their values. A trigger requires the league's number of weights, nonnegative numbers, a positive newest weight, a sum of one within 1e-10, and scoring with exactly the league's statistics. `player_additions` and `competition_player_positions` take their allowed positions from the league and their last week from `final_week`. `player_game_stats.stats_json` holds basketball statistics; football rows keep the named columns. The migration rebuilt three tables, so it drops and recreates their triggers.

`0020_hoopr_imports.sql` adds `schedule_snapshots.league` (existing rows are NFL), so every read of the latest schedule filters by league and season. It also adds the completion guard for `fpm-hoopr-v1` imports. See docs/IMPORTING.md.

`0021_basketball_markets.sql` adds `player_game_stats.minutes`, which basketball imports fill so the D33 pool rule can average minutes. It rebuilds `market_initializations` so the opening week can exceed 18 and adds a trigger that keeps it at or below the competition's `final_week`. The rebuild recreates the table's triggers.

`0022_observation_window.sql` rebuilds `settlement_observations` so `observation_order` runs from 1 to 10, the engine's weight limit, instead of 1 to 3. A basketball rating uses five observations. Its four triggers from 0004 are recreated unchanged.

`0023_team_names.sql` adds `team_names`, the display name and abbreviation for each league's team ID. The basketball schedule import fills it, and the market and player reads join it. It is a display projection: settlement, trading and import evidence never read it, and a team without a row is shown by its code.

`0024_no_maximum_price.sql` rebuilds `competition_settings` so `maximum_price_cents` can be NULL, which means no maximum share price (D34), and makes NULL the default. Existing rows keep their values and the table's four triggers are recreated unchanged. It then adds a settings version without the maximum for each draft or active competition, makes it active and writes a `SETTINGS_CHANGED` audit entry. Initial and entry prices store the largest safe integer as `upper_limit_cents` when there is no maximum.

`0025_player_locks.sql` adds `period_player_locks`, each competition player's lock for a period (D35), and `market_periods.player_locks_at`, when the market job set them. A trigger stops a lock from moving later, and `player_locks_at` can be set once. It recreates `market_permitted_transition` and `enforced_deadline_no_extension` so that the update that first sets a period's locks may move its close later and reopen a locked period, provided the period has no settlement run. Trades, orders and fills read a player's lock from the table, or the period's close when the locks are not set yet; once they are set, a player missing from the table is locked.

## Competition boundaries

Step 9 uses existing tables for portfolio valuation and rankings; it adds no migration. Private reads include membership scope in the same statement as balances/history, and current valuation pins every holding to the competition's active published version. Ranking queries select published snapshots only and apply the accepted D07 baselines in exact integer arithmetic. See docs/PORTFOLIOS.md.

`0009_settlement_leases.sql` adds fenced processing leases and transactional lease guards. `0010_market_settlement.sql` adds immutable schedule, initialization and settlement input snapshots, operation guards and permitted market transitions. There are 39 application tables. Earlier schedule cutoffs apply atomically with the calendar revision; enforced cutoffs cannot be extended. See docs/SETTLEMENT.md for preview, publication and recovery contracts.

`0011_continuous_competitions.sql` adds `competitions.continuous` and no tables. A continuous competition's `ends_at` must be 9,007,199,254,740,991. Triggers reject completing it, changing its format after a published settlement, and changing the season of an initialized competition except to open the next season's current period.

Every competition-owned relationship carries `competition_id`. A holding references both a membership and an eligible player in that competition. A trade references its membership and the period's opening price version. Migration 0018 (D32) removed the foreign key to the exact posted price: `price_per_share_cents` is the average per share rounded half up, and a check requires it to equal (2 × total + quantity) / (2 × quantity) in integer arithmetic. The `trade_requires_player_price` trigger requires a published price for the player and, in an `fpm-v1` period, a total of exactly quantity × that price. A cash entry referencing a trade must match its competition and participant. Settings used by a settlement must match the period; its price version must reference the same settings and run.

The active period and price pointers also use compound foreign keys. They cannot point to another competition. A current price pointer can reference only a published version. Indexes cover participant history, weekly demand and price history, as well as leaderboard reads.

D1 does not provide application row-level authorization. A trusted connection can issue SQL against any competition. The internal member access functions require both competition and user IDs, and all queries bind those values. HTTP handlers derive the user from a verified session and check membership/roles before private reads. Trading repeats the membership and session checks inside the atomic operation.

## Membership funding

`createMembership` is an internal persistence primitive, not a registration endpoint. Its one SQL statement inserts a membership only if the competition/user pair does not already exist, and copies starting cash from the competition's `starting_cash_quotes` row. The public join handler uses a separate guarded INSERT in the same transaction as its audit entry, checking enrollment, end time and the quote. The immutable joined_at is join time, including for late entrants.

`0014_player_additions_positions.sql` implements D21 with `player_additions` and `competition_player_positions`, bringing the count to 42 application tables. An addition records the requested position, requester and reason; publication sets its entry period once. Position history is append-only and references the import and price version that established each change.

`0013_open_signup_usernames.sql` implements D19. It adds `users.username` with a format check and a case-insensitive unique index. Triggers require a username before a membership insert, prevent removing a username, and reject new join codes and new membership requests. Existing join codes are cleared; earlier requests remain for audit. It adds no tables.

`0012_percentile_funding.sql` implements D18. The `starting_cash_quotes` view returns one quote per competition from its active settings: the fallback `starting_cash_cents` while fewer than `starting_cash_minimum_population` ACTIVE or SUSPENDED members have traded, and otherwise the nearest-rank `starting_cash_percentile_bp` value of their cash plus holdings at the active published price version. The membership insert trigger rejects any amount other than the quote. Another insert trigger writes an immutable `membership_funding_records` row with the quote's inputs, bringing the count to 40 application tables.

The insert trigger writes one INITIAL_CREDIT ledger row. A ledger trigger applies that credit to the membership's cached cash balance in the same database operation. Concurrent duplicate calls return the same membership, and duplicate ledger credits fail. Membership identity and starting cash cannot be rewritten or deleted.

The ledger owns the cash projection. The trading service commits the trade, its matching signed ledger entry and the holding update in one D1 batch. The ledger trigger changes cash, and database checks abort the batch if it becomes negative. A direct cash edit that disagrees with the ledger is rejected.

The first release permits only initial credits and zero-fee trade entries. Additional cash adjustments and nonzero fees require an approved policy and a later migration. Enrollment, concentration and cost-basis allocation follow accepted decisions D04, D02 and D11.

## Trade records

Each trade stores a participant-scoped idempotency key, request fingerprint and original JSON response. The uniqueness boundary is competition + participant + key. A separate competition or participant may use the same key. Trades record their price version and the signed change in cost basis for later reconciliation.

Step 7 implements market/deadline authorization, balance/share/concentration checks and the complete atomic trading transaction. Its exact snapshot comparison aborts stale proposals inside the transaction. Cost-basis allocation follows accepted D11 with BigInt intermediates in the service; the snapshot comparison includes the owned quantity and basis used by that calculation. Trusted internal SQL helpers are not public trading endpoints.

## Immutable histories

Settings rows are immutable versions; changing configuration creates another version. A competition selects its current version, and market periods/settlements reference their chosen snapshots. A draft period's selected version can change before its ownership snapshot is sealed. This storage supports the configuration policy; no administrator settings editor is enabled yet.

Trades, cash ledger entries, price rows, portfolio snapshots, settlement observations, opening ownership, statistics revisions and audit records reject updates/deletes. They also reject duplicate `INSERT OR REPLACE`, which can otherwise bypass delete triggers in SQLite. Published version headers and completed imports are immutable.

Statistics have no default scoring zeros. Nullable raw fields allow ingestion to record incomplete data without pretending it is complete. Ingestion and settlement validation in steps 5 and 8 must reject missing required inputs. Corrections create new import/statistic revisions. Settlement observations link exact player-specific revisions from completed imports and record the competition's fantasy points and effective weights.

## Hosted size limits

Hosted D1 limits a string, BLOB or row to 2,000,000 bytes and a SQL statement to 100 KB. The local emulator enforces neither, so code must. A 587-player initialization is about 4 MB of JSON. Migration `0017_stored_parts.sql` adds `stored_parts`, an insert-only table of ordered parts of at most 400,000 characters. The full initialization, initialization preview and settlement result live there; their owner rows keep a small index with `{"stored":{"parts":n}}` plus the fields SQL reads. The migration converted existing rows; the reassembled values match the originals byte for byte.

Write parts with `writeParts` before the batch that writes the owner row, and read them with `readParts` or `readStoredJson` from `src/worker/db/parts.ts`. `writeParts` sends batches of at most 4 MB, because a 1,900-player initialization written in one batch was about 15 MB and failed (docs/BASKETBALL_PLAN.md, phase 1). The owner ID must belong to that exact value, such as a new preview or run ID, so a retry rewrites identical parts and parts without a committed owner row are never read. The published initialization keeps its parts under `competitionId:previewId` and names that owner in its `stored` reference. A missing part fails with `STORED_VALUE_INCOMPLETE`. Settlement inputs no longer contain the initial history: it is immutable, so `parseMarketState` attaches it after the compared state is read. The schedule is attached the same way from its immutable snapshot, and the holdings are read in the same batch as the compared state, which carries trade and ledger counts in their place. The compared state itself must stay under the value limit, and `readMarketState` stops with `MARKET_STATE_TOO_LARGE` before it reaches it. Bound JSON lists are split into groups, so no single bound value approaches the limit.

## Period ownership

`freezeOpeningOwnership` captures every eligible player's total shares within a draft period's competition, then seals that snapshot in one batch. It inserts zeros for players with no holdings. First-period ownership must be zero. Repeating the operation returns the original snapshot, even if holdings have since changed.

The seal requires a row for every competition player and cannot be removed. Rows cannot be modified or added after sealing. Step 8 must call this helper at the actual period boundary, after previous trading and settlement are finished. It is not exposed through the API.

## Publication

Price versions begin STAGED. Each version owns its prices, input observations and portfolio snapshots. Published versions reject new child records. Partial unique indexes permit one published initial version per competition, one published price version per period and one published settlement run per period. Different unpublished previews may coexist.

Step 8 must validate game completion, dataset completeness, price coverage and portfolio coverage before approval, then publish the prepared version and switch the competition pointer atomically. The database constraints prevent duplicate publication and invalid references; they do not replace that readiness validation.

Competition lifecycle is separate from weekly market state. Opening a period requires an active competition, published opening prices and a sealed opening-ownership snapshot. Completed periods cannot reopen. Complete the open period before completing the season competition. Completed competitions cannot become active again.

## Reconciliation

`cash_reconciliation` compares each cached balance with the signed ledger total. `holdings_reconciliation` compares holding quantities and cost basis with summed trade changes, including cases where either the holding or corresponding history is absent. These views are internal diagnostics, not unscoped API responses.

`reconcileMember` filters both views to one competition and participant. Nonzero differences indicate a failed invariant that must be investigated before settlement. Reconciliation reports differences; it does not rewrite financial history.

## Verification

`npm run test:db` applies every migration to a new disposable D1 instance for each test. It checks concurrent duplicate joins, invalid monetary/quantity values, competition references, immutable history, source corrections, ownership snapshots and settlement uniqueness. It also injects failures into D1 batches to prove rollback of preceding cash/trade writes.

Test storage lives under `.wrangler/db-tests`. Cleanup checks the resolved path remains inside that directory before deleting each test's own files. Test users and competitions never enter the development database. The app's browser layout does not change in step 3.

Cloudflare documents enforced [D1 foreign keys](https://developers.cloudflare.com/d1/sql-api/foreign-keys/), [migration tracking](https://developers.cloudflare.com/d1/reference/migrations/) and [transactional batches](https://developers.cloudflare.com/d1/worker-api/d1-database/). Tests exercise those behaviors through the installed local runtime.
