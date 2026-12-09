# Men's college basketball build plan

This plan builds the men's college basketball competition accepted in D33 (docs/DECISIONS.md). The NFL competition keeps running unchanged throughout. Each phase ends with `npm run check` and the browser tests passing, so work can stop between phases without leaving the NFL site broken.

## Starting point

Much of the system already works for any sport:

- Trading, live prices (D32), orders (D28), the cash ledger, portfolios, rankings, membership and sign-in do not depend on the sport.
- The engine already prices from individual games. `selectObservations` in src/shared/engine/history.ts takes one entry per game, so two or three games in a week become two or three observations without a new concept.
- `competitions`, `players` and `games` already have `sport` and `league` columns.

These parts assume the NFL and need work:

| Area           | NFL assumption                                                                     | Where                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Scoring        | Ten football statistics, fixed in code and in the settings default                 | src/shared/engine/scoring.ts, `competition_settings.fantasy_scoring_json`, `player_game_stats` columns |
| Rating weights | Exactly three weights, stored in three columns with a sum check                    | src/shared/engine/pricing.ts, `performance_weight_1` to `_3`                                           |
| Positions      | QB, RB, WR and TE in about a dozen places, including two CHECK constraints         | migration 0014, schemas.ts, import-contract.ts, ticker.ts, admin and settlement modules                |
| Season         | Weeks 1 to 18, week 18 ends the competition                                        | import-contract.ts, schedule.ts, pool.ts, initialize.ts, calculate.ts, season.ts, review.ts, inputs.ts |
| Schedule       | At most 300 games, one game per team per week                                      | src/worker/settlement/schedule.ts                                                                      |
| Imports        | Schema `fpm-nflverse-v1`, one game per player-week, gsis player IDs (`00-0000000`) | src/shared/import-contract.ts, src/worker/imports/service.ts                                           |
| Publication    | Not before Tuesday in Chicago                                                      | `followingTuesday` in schedule.ts, service.ts                                                          |
| Importer       | nflreadr sources, snap counts and weekly rosters                                   | scripts/nflverse-importer.R, scripts/schedule-importer.R, both workflows                               |
| Interface      | QB/RB/WR/TE filters, football statistics, "kickoff" wording                        | PlayerResearch.tsx, Participant.tsx, TradeForm.tsx, admin pages                                        |

The approach is a sport definition: one shared object per league that lists its positions, scoring statistics, default scoring, rating weights, season shape and wording. Code reads the competition's league and takes everything sport-specific from that definition instead of from constants. The NFL definition reproduces today's behavior exactly, so the existing tests check that nothing changed.

## Phase 1: Scale check

College basketball is about four times the size of the NFL market. In 2025–26 the 15-minute pool had 2,714 players, the regular season had about 5,500 games, and Division I rosters hold about 5,500 players. Several current limits will not hold:

- An import is at most 48 chunks of 96 KB, about 4.6 MB. A week of every Division I player with two games each is roughly 6 to 8 MB.
- `marketStateSql` captures the pool, prices, schedule and imports in one statement for every settlement and compares it again at publication. The schedule alone would be close to 1 MB.
- The schedule schema rejects more than 300 games.
- Settlement runs inside one Worker request.

Before building anything else, load a synthetic market of 2,800 players and 5,500 games into local D1, run initialization and one settlement, and measure the statement sizes, row sizes and Worker CPU time. The result decides whether the schedule and import bodies move to `stored_parts` (migration 0017's approach), whether settlement splits into batches, and how far the chunk limit must rise. Hosted D1's 100 KB statement and 2 MB row limits apply here, and the local emulator does not enforce them, so the check must measure sizes explicitly.

### Results (December 8, 2026)

tests/integration/scale.test.ts builds a synthetic NFL-format market in a disposable database. It imports 18 weeks of history, initializes, adds members, imports and settles one week, and publishes. It records every statement's SQL and bound value sizes, batch sizes, wall time and CPU time. It runs only when `FPM_SCALE_PLAYERS` is set, so `npm run check` skips it:

```powershell
$env:FPM_SCALE_PLAYERS = 950; npx vitest run --config vitest.integration.config.ts tests/integration/scale.test.ts
```

The current import format allows at most 1,920 players a week (48 chunks of 40 records), so 2,800 players could not be loaded directly. The run with 950 players and 300 members completed. The run with 1,900 players imported all 18 weeks, then failed at initialization: the batch that writes the initialization preview, about 15 MB, dropped the local database connection. The estimates for 2,800 players scale the 950-player measurements by player count, use two games per player-week, and assume 500 members holding 15 players each. CPU times are Node.js measurements of the same code and approximate Worker CPU time.

| Measurement                             | 950 players (measured) | 2,800 players (estimated)       | Limit                                                              |
| --------------------------------------- | ---------------------- | ------------------------------- | ------------------------------------------------------------------ |
| Settlement inputs captured and compared | 364 KB                 | 2.3 MB                          | 1.9 MB (`MARKET_STATE_TOO_LARGE`)                                  |
| Of which the schedule                   | 37 KB (288 games)      | 775 KB (6,000 games)            |                                                                    |
| Of which holdings                       | none in the test       | 640 KB                          |                                                                    |
| Initialization preview batch            | 7.4 MB                 | 22 MB or more                   | crashed the emulator near 15 MB                                    |
| Initialization publication batch        | 10.2 MB                | 30 MB or more                   |                                                                    |
| CPU to prepare initialization           | 4.3 s                  | over a minute                   | 30 s per request by default, 5 min maximum                         |
| CPU in the slowest settlement request   | 0.9 s                  | 8 s in week 1, rising each week | 30 s per request by default                                        |
| Requests to prepare a settlement        | 27                     | about 75                        | the admin page tries 100; the market job sends one every 5 minutes |
| One week's import                       | 0.77 MB, 24 chunks     | about 7 MB, about 175 chunks    | 48 chunks, and `import_chunks` allows indexes 0 to 47              |

The largest single SQL statement was 6.4 KB, well under 100 KB, and the largest bound value was a 400 KB stored part. Statement length is not a problem. Volume is: the size of the compared inputs, the size of single batches, and the number of requests.

Two patterns cause most of the CPU time. `prepareInitialization` and `calculateSettlement` select each player's history with `history.filter` over every entry, and initialization matches each kept history entry against every player's observations. Both grow with players times history entries. With 2,800 players and twice as many games, that is about 17 times the 950-player work. Settlement also rereads every settled week's import, so its share grows through the season.

### Changes chosen

These are implementation changes. None of them changes a pricing or trading rule.

1. Group history by player with a `Map`, and match kept entries through a `Set` of revision IDs, in initialize.ts and calculate.ts. This makes both linear. The NFL tests must give identical results.
2. Take the schedule out of the compared settlement inputs. Schedule snapshots are immutable, so comparing the snapshot ID detects any change. Settlement reads the snapshot separately, and large snapshots go into `stored_parts`.
3. Compare change markers for holdings in place of their full contents: per competition, the count and newest row of trades and of the cash ledger. Holdings change only through trades, and each trade writes both rows, so the comparison still detects every change. Settlement reads the holdings separately. Members stay in the comparison in full, because a suspension changes a membership without writing a trade or ledger row; at about 100 bytes a member, 500 members are 50 KB. This keeps the compared inputs near 0.95 MB at 2,800 players.
4. Write stored parts in their own batches of at most 4 MB before the final guarded batch, for initialization previews, initialization publication and settlement results. Parts are keyed by the preview or run ID, so a retry rewrites the same parts and a part with no finished owner is never read.
5. Stage settlement in larger steps: 100 prices or 100 portfolios per batch, and as many batches per request as fit in 10 seconds. That cuts a 2,800-player settlement to a few requests, which the admin page and market job both finish quickly.
6. Raise the import limits for NCAAM in phase 4: a new chunk table or migration without the 0 to 47 check, up to 256 chunks, and records only for players who appear in a Division I box score that week or are in the pool.
7. Leave `limits.cpu_ms` at its default until the changes above are measured again. If initialization still needs more than about 15 seconds, raise it to 120,000 for headroom.

Changes 1 to 5 also apply to the NFL market and make it faster. They come first in phase 2, before any basketball code. When they are done, rerun the scale test at 950 and 1,900 players, and add a 2,800-player run once the phase 4 import limits allow it.

### After changes 1 to 5 (December 8, 2026)

Changes 1 to 5 are implemented. `npm run check` passes, including a new settlement test that a holdings change or a new schedule snapshot still invalidates a prepared settlement. The scale test now completes at both sizes:

| Measurement                              | 950 before              | 950 after | 1,900 after |
| ---------------------------------------- | ----------------------- | --------- | ----------- |
| CPU to prepare initialization            | 4.3 s                   | 1.4 s     | 1.7 s       |
| CPU to publish initialization            | 0.5 s                   | 0.4 s     | 1.2 s       |
| Requests to prepare a settlement         | 27                      | 1         | 1           |
| CPU for the whole settlement preparation | 11.7 s over 27 requests | 1.4 s     | 1.8 s       |
| Settlement inputs compared               | 364 KB                  | 327 KB    | 623 KB      |
| Largest batch of stored parts            | 7.4 MB                  | 4 MB      | 4 MB        |

At 2,800 players the compared inputs scale to about 0.95 MB with no dependence on the schedule or the number of holdings, and initialization and settlement stay a few seconds of CPU. The batch that publishes an initialization still carries every opening price with its explanation, because publication must be one atomic batch. It is about 5.6 MB at 1,900 players and about 8 MB at 2,800. That size worked locally, but hosted D1 does not document a limit for a whole batch, so the first hosted basketball initialization needs a check, or a rehearsal on a separate hosted database, before launch.

Deploying these changes alters the compared inputs, so a settlement prepared before the deploy cannot be published afterward. Deploy after a week is published, or prepare the week again after deploying.

## Phase 2: Sport definitions and the engine

- Add `src/shared/sports.ts` with an `NFL` definition (today's values) and an `NCAAM` definition: positions G, F and C; statistics points, rebounds, assists, steals, blocks and turnovers; Yahoo scoring (1, 1.2, 1.5, 3, 3, −1); weights 5/15, 4/15, 3/15, 2/15 and 1/15.
- Make `scoreStats`, `validateScoring` and the raw statistics type take the sport's statistic list. The football yardage exception (yards can be negative and fractional) becomes a per-statistic property.
- Let `validateWeights` and `calculateRating` accept any number of weights, newest first, still requiring a positive newest weight and a sum of one. Short histories keep renormalizing.
- Replace the `Position` type and the hard-coded lists in the engine with the sport's positions.
- Add basketball engine fixtures next to the NFL ones: scoring examples, five-game ratings and renormalization with one to four games.

Done when every existing NFL engine test passes unchanged and the basketball fixtures pass.

Done December 8, 2026. `src/shared/sports.ts` holds both definitions, and the scoring, rating, history selection and initialization functions take the sport from the scoring snapshot and the window from the weights. The NFL unit tests pass unchanged, and `tests/unit/sports.test.ts` adds 11 basketball tests. Settlement still passes the weight count but keeps the NFL position list, week 18 and the Tuesday opening; phases 3 and 6 replace those.

## Phase 3: Database migration

Migration 0019 (never edit 0001 to 0018):

- Settings: add a `performance_weights_json` column with a check that the weights are nonnegative, the first is positive and the sum is one. Existing rows copy their three columns into it. Reads switch to the JSON column. Removing the old columns is not needed.
- Positions: rebuild `player_additions` and `competition_player_positions` without the QB/RB/WR/TE CHECK, and enforce the allowed positions per league with a trigger that joins `competitions.league`. Copy and rebuild the way migration 0018 rebuilt `trades`.
- Statistics: add a `stats_json` column to `player_game_stats` for sports other than football, or a separate basketball table. Pick after phase 1, by what settlement reads.
- League values: `NCAAM` for the league, `basketball` for the sport, and `hoopR` (ESPN) as the provider. A season is numbered by the year it ends, as ESPN does, so 2026–27 is season 2027.
- Add a per-competition final week, so the end of the competition comes from data instead of the constant 18.

Done when `npm run test:db` passes with a new test that creates an NCAAM competition beside the NFL one and checks that each rejects the other's positions.

Done December 8, 2026, as `migrations/0019_sports.sql`. The weight columns were removed instead of kept, because the old check required three weights summing to one. League values live in new `leagues` and `league_positions` tables, which also fix each league's scoring statistics and number of weights. Basketball statistics go in `player_game_stats.stats_json`. Three tests in `tests/integration/database.test.ts` cover the leagues. Two fixtures that relabel the test competitions' league now drop the trigger that fixes a competition's league.

Left for later phases: the worker still lists QB, RB, WR and TE in the admin pool, player additions, settlement overview and calculation, and the import contract; week 18 still appears in settlement, import review and `market_initializations.first_week`; competition creation still inserts NFL only.

## Phase 4: Import contract and schedule

- New import schema `fpm-hoopr-v1` beside `fpm-nflverse-v1`. A record stays one player per week, as `import_records` requires, but holds a list of games, each with its participation, statistics and evidence. Player IDs are `espn:` followed by the ESPN athlete ID, which stays the same through transfers.
- Each game records whether it is a conference tournament or postseason game. Those games are stored but produce no observation (D33 item 4).
- Participation from the box score: a row with minutes above zero is `PLAYED`. A row with `did_not_play` is `DID_NOT_PLAY`, a zero-point observation as in D09. A row with zero minutes and no `did_not_play` flag needs the decision in the open questions below. A team game with no row for the player stays `UNKNOWN` until reviewed.
- The schedule schema takes a sport. For NCAAM it allows several games per team per week, Division I teams only, and about 6,000 games, stored through `stored_parts` if phase 1 says so.
- Scoring weeks run Monday through Sunday in America/Chicago. A game belongs to the week of its tip-off, and the week's cutoff is its first scheduled tip-off.
- Raise the chunk limit for NCAAM imports to the size phase 1 measured.

Done when the contract tests cover both schemas and the import routes accept a basketball fixture.

Done December 8, 2026. `src/shared/hoopr-contract.ts` defines `fpm-hoopr-v1`, and `migrations/0020_hoopr_imports.sql` adds a league to schedule snapshots and the completion guard for the new schema. Changes from the outline above:

- Participation per game is `PLAYED`, `DID_NOT_PLAY` (the flag or zero minutes, D33 item 7), `ABSENT` (no box score row, D33 item 8), `GAME_NOT_PLAYED` (postponed or canceled; no observation) and `UNKNOWN`. A record must list every game its team played that week, so an absence is always explicit.
- The chunk count stays at 48. Basketball chunks hold up to 200 records in 256 KB, which allows 9,600 players and 12 MB a week without rebuilding `import_chunks`.
- Completion binds each chunk's records once and the players, games and statistics as small lists, which keeps the batch near the size of the import.
- The schedule is stored whole: 6,000 games is about 0.8 MB, under the 1.9 MB limit the route now enforces. It records `weekOneStartsOn`, and every game with a tip-off must fall in its Monday-to-Sunday Chicago week.
- `readHooprImportHistory` gives settlement the same history entries as the NFL reader. `readImportHistory` now refuses basketball imports.

Tests: `tests/unit/hoopr-contract.test.ts` (8) and `tests/integration/hoopr-imports.test.ts` (4), with fictional players in `tests/helpers/hoopr-fixture.ts`.

Left for phase 6: `storeSchedule` still pauses a period when any game of its week is postponed, canceled or missing a tip-off, which suits the NFL but would pause most basketball weeks. Automatic imports still record their actor as `github-actions:nflverse`.

## Phase 5: R importer

- Add hoopR to renv.lock (pinned like the nflverse packages) and restore with `npm run r:setup`.
- `scripts/hoopr-importer.R` builds a week's artifact. During the season it reads each game straight from ESPN through hoopR's per-game box score function, so Sunday's games are available that night. For past weeks it reads the release files (`load_mbb_player_box`, `load_mbb_schedule`), which arrive about 6 a.m. the next day. Both paths produce the same records, and a test checks that they agree on a past week.
- `scripts/hoopr-schedule.R` writes the Division I schedule and tags conference tournament games. ESPN labels tournaments regular season, so the tag comes from the game's notes and conference flags. The 2025–26 notes include names like "SEC Tournament - Final".
- Map PG and SG to G and SF and PF to F. Rows marked ATH or with no position go to review.
- Add tests to `npm run test:r` and `npm run test:r-upload` using cached 2025–26 games.
- A schedule refresh workflow for NCAAM, started by the existing Cloudflare market job, like the NFL one.

Done when a local run builds and uploads a 2025–26 week and the Worker accepts it.

Done (December 9, 2026). renv.lock adds hoopR 3.1.0 and 14 packages it needs; the locked versions of existing packages already satisfy it. `scripts/import-hoopr.R` builds a week from release files or, for the current week, from ESPN directly, and `scripts/import-hoopr-schedule.R` uploads the schedule. The market job starts `.github/workflows/hoopr-schedule.yml` for an active NCAAM competition and passes its season. docs/IMPORTING.md describes the rules.

- Every 2025–26 week builds: about 5,700 players, 29 chunks and at most 6.2 MB a week. Conference tournaments fall in weeks 18 and 19, and the postseason in weeks 20 to 23.
- 2025–26 week 10 (5,664 players, 343 games) uploaded to a disposable local database through the real routes and completed.
- Live and release builds of 2026–27 week 5 produced identical records apart from confirmation times. The live build took about four minutes.
- The only unresolved rows were box score rows with zero minutes and recorded statistics, 0 to 9 a week. D33 item 9 scores them as played games, so no 2025–26 week has an unresolved row.
- In 2026–27 two games are played on Sunday, November 1, so week 1 runs October 26 to November 1 and the 182-game opening Monday is week 2.

Left for later: a manual CSV for basketball (phase 8).

## Phase 6: Market lifecycle and settlement

- Read the season shape from the sport definition and the competition's final week everywhere the code uses 18.
- Publication for NCAAM is allowed once every game of the week is final and the import is complete. There is no Tuesday wait. Publication opens the next week at once, and the window runs until the next week's first tip-off (D33 items 2 and 3).
- Initialization: the pool fills with Division I players who have at least five games this season and average 15 or more minutes in them (D33 item 5). History uses the previous regular season and the current season's weeks before the opening week, as D24 does for the NFL. Positional medians come from G, F and C.
- Additions: the proposal list shows players who reach the threshold after initialization, and each joins through D21 at the median price for their position.
- The competition completes after the final week's settlement, as D27 does after week 18.

Done when a local replay of 2025–26, opening in week 8 and settling through the last regular-season week, runs end to end with simulated trades and matches the engine's expected prices.

Done (December 9, 2026). Settlement, initialization, the pool, additions, creation and the market job read the league and the competition's `final_week` instead of assuming the NFL.

- An NCAAM competition is created from the stored schedule: `final_week` is its last week with a regular-season game, and settings take the league's scoring and weights. 2025–26 ends in week 18.
- Only timed regular-season games set an NCAAM week's cutoff. Postponed, canceled and untimed games are left out instead of pausing the week, and tournament games never count. A schedule snapshot stays fresh for 36 hours.
- Publication opens at the cutoff for NCAAM, so a week can publish as soon as its import is complete, and the next week opens at once.
- Pool fill and addition proposals use D33 item 5 with the new `player_game_stats.minutes` column (migration 0021). Initialization takes the previous season's weeks from its stored schedule.
- Migration 0022 allows five observations per price. The NFL limit of three was a table check.
- A player with no record in a complete basketball week has no observation, by D33 item 8, instead of blocking settlement.
- Automatic basketball imports record the actor `github-actions:hoopR`.

`tests/integration/hoopr-replay.test.ts` replays 2025–26 when `FPM_HOOPR_REPLAY` names a folder of release-built weeks. It runs on `tests/helpers/clock-database.ts`, a D1 stand-in over node:sqlite whose SQL clock follows the test clock. The pool held 2,681 players. From week 8 to week 18 twelve simulated members made 3,260 trades and filled orders, one addition entered at its position's median, every week published, and the competition completed with cash and holdings reconciled. `tests/helpers/replay-check.ts` recomputed every price with a previous price from the raw import files and the shared engine, and all matched.

Eight 2024–25 games in weeks 1, 3, 6 and 11 never became final in hoopR's release files, and their 75 rows blocked those players' history. D33 item 10 now counts such a game as not played once its season is over, and the rebuilt weeks have no unresolved rows.

## Phase 7: Interface

- Position filters, ticker positions, admin pool and addition screens read the sport's positions.
- Player research and history show basketball statistics (points, rebounds, assists, steals, blocks, turnovers and minutes).
- Wording comes from the sport definition, for example "tip-off" instead of "kickoff".
- The rules page and calculator use the competition's scoring and weights.
- New accounts already join every open competition (D30), so no enrollment change is needed. The competition list shows both sports.
- Browser fixtures for an NCAAM competition, kept inside tests as required.

Done when the browser tests cover a basketball competition and every NFL browser test still passes.

Done. Participant screens read the sport from the market's `league`. Filters, the ticker, research statistics, schedule wording, the rules text and the calculator's points fields follow the sport definition, which now also has position names and the scoring name. Player research lists every game of the week (`games` replaces `game`). The competition list and headers show the sport and the season span. Administrators choose the league when creating a competition; the pool, addition, initialization and settlement screens use its positions, final week and history weeks. `/api/data-status` takes a `league`. `tests/e2e/basketball.spec.ts` covers a basketball competition, and the 54 NFL browser checks still pass. The public landing and legal pages still describe only the NFL; they change with the launch.

## Phase 8: Weekly routine and documentation

- Give "Weekly update.cmd" a league choice. For NCAAM it runs after Sunday's last game (usually by 12:30 a.m. Central), builds the week from ESPN, checks that every game is final and every pool player is covered, and uploads. You then prepare, review and publish on the site as now.
- Update docs/GAME_RULES.md, docs/PRICING_MODEL.md, docs/IMPORTING.md, docs/DATA_PIPELINE.md, docs/SETTLEMENT.md, docs/ADMINISTRATION.md and docs/WEEKLY_UPDATE.md, and add the five-game and basketball scoring fixtures to the rule documentation.

Done (December 9, 2026). `Weekly update.cmd` finds every league with a locked week and handles each in turn; `-League` limits it to one. Basketball weeks build with `npm run import:ncaam`, which reads the current week from ESPN. The script stops a league if any regular-season player game is unresolved, any counted game is not final, or a pool player is missing. A dry run on 2026-27 week 7 stopped at the first check, as it should while games remain, and the checks pass on the stored week 6 data (363 final games, all 2,578 pool players). `tests/fixtures/basketball-reference.json` and `tests/unit/basketball-reference.test.ts` check the Yahoo scoring, the five weights, renormalization and a weekly price; PRICING_MODEL.md and GAME_RULES.md describe them.

## Phase 9: Launch

1. Deploy the code and apply migration 0019 to the hosted database.
2. Load the 2025–26 season and the 2026–27 weeks so far through the importer.
3. Create the NCAAM 2027 competition, fill and review the pool, and initialize at the current week.
4. Publish, and run the first Sunday night update.

Deployment and publication stay your actions, as now.

## Timing

The 2026–27 regular season runs to about March 7, 2027, about 13 weeks from now. Phases 1 to 7 are the bulk of the work. Opening in early January leaves about nine weeks of play this season. Launching for the 2027–28 season in November gives a full season and time to run the 2025–26 replay as a rehearsal.

## Open questions

These come up during the build. Phase 1 does not depend on them.

1. Zero-minute rows. Accepted as D33 item 7: a zero-point observation.
2. A player absent from his team's box score. Accepted as D33 item 8: no observation. A zero-minute row with recorded statistics was settled in phase 5 as D33 item 9: a played game scored from those statistics.
3. Launch target: early January 2027 in this season, or November 2027.
4. Simulated users (D29, D31) for the basketball competition: whether to seed them and run "Simulated trades.cmd" for it.
5. A past-season game that never became final. Accepted as D33 item 10: not played once the season is over, so no observation.
