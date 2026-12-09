# Imports

Step 5 runs R outside Cloudflare and uploads normalized weekly snapshots to the Worker. The tested versions are R 4.6.1, nflreadr 1.5.1 and nflfastR 6.0.0. `renv.lock` pins their dependencies. Routine imports use nflreadr's published summaries, which nflfastR generates upstream; pricing stays in TypeScript.

## Local setup

Install R 4.6.1 and run `npm run r:setup`. The bootstrap restores the lockfile into `.r-library`. R commands use `--vanilla` so a personal R profile cannot alter the importer. Run `npm run test:r` to check the scoring-field mappings and manual CSV validation.

Apply migration 0005 with `npm run db:migrate`. The API is disabled for imports until credentials are configured. Set a random `IMPORT_TOKEN` of at least 32 characters in local `.dev.vars` for automatic imports. Manual imports require a different `MANUAL_IMPORT_TOKEN` and a `MANUAL_IMPORT_ACTOR` identifying its responsible operator. Keep these values out of source control. Hosted versions are Wrangler secrets, set separately for each environment during deployment.

`npm run import:nfl -- --season 2025 --week 1 --out artifacts/historical-week` downloads the required sources and creates a local preview without sending anything. The output contains `manifest.json`, checksum-addressed chunk descriptions and `preview.json`. Source RDS snapshots are cached in `.data-cache`. `--cached` explicitly reuses those files for offline reproduction; scheduled jobs always fetch fresh data.

Set `FPM_IMPORT_URL` to the application's origin and `FPM_IMPORT_TOKEN` to the automatic import credential, then run `npm run import:nfl -- --artifact artifacts/historical-week --upload` to send that exact artifact. HTTPS is required except for localhost/127.0.0.1. Redirects are disabled so authorization cannot follow a redirect to another host. Upload requests retry temporary failures and reuse the same import ID and chunks. Do not put a credential in a command argument or URL.

## Verified field mapping

The November 25, 2026 inspection used actual 2025 and 2026 release data. Player identity is `player_id` in statistics and `gsis_id` in weekly rosters. Snap counts join through the roster's exact `pfr_id`, game ID and team. Names are display fields, never join fields. Every source is filtered to the selected regular season/week.

The normalized fields copy `passing_yards`, `rushing_yards`, `receptions` and `receiving_yards`. Touchdowns map from `passing_tds`, `rushing_tds` and `receiving_tds`; interceptions map from `passing_interceptions`. Two-point conversions are the sum of the credited passing, rushing and receiving conversion columns.

Lost fumbles use `fumbles_lost_total`. nflfastR's current calculation counts all lost fumbles in that total, including the component categories. Adding sack/rushing/receiving losses to it would double-count them. Provider fantasy totals are ignored. [nflfastR calculation source](https://github.com/nflverse/nflfastR/blob/master/R/calculate_stats.R)

Missing required columns stop preparation. Missing numeric values leave the raw-stat snapshot unresolved; they do not become zero. Negative yardage is valid. Counts must be nonnegative integers. A changed upstream schema needs an inspected mapping change and tests before it is accepted.

## Participation evidence

A positive snap count or a positive recorded game-event count can establish `PLAYED`. Under accepted D26, a player with positive snaps and no row in the weekly statistics file gets zero raw statistics when the game is final and the file has rows for that game, because the file has a row only for players with a recorded event. If the file has no rows for the game, the record stays unresolved, so a delayed statistics release is never read as zeros. A statistics row with missing values still requires review.

Accepted D25 settles other players in a final game from the weekly roster and snap counts, when they have no positive snaps, no game events and no nonzero statistics. Game-day inactive (`INA`) becomes `INACTIVE`, a zero-point observation. An active (`ACT`) player is `DID_NOT_PLAY`, also zero points, only when the snap file lists the team's game. Under D27, a reserve list (`RES`) becomes `NOT_ON_GAME_ROSTER`, which has no game and adds no observation. Every other code, including practice squad (`DEV`), released (`CUT`), exempt (`EXE`), retired (`RET`) and traded (`TRD`), becomes `INACTIVE`, a zero-point observation for the team's game. A player listed on a roster earlier or later in the season but absent this week takes the team from the nearest earlier roster week, or the nearest later one. A team with no game that week gives `BYE`, because nflverse leaves bye teams out of weekly rosters; otherwise the player is `INACTIVE` for that team's final game, or `UNKNOWN` until the game is final. D26 also adds a `NO_GAME` record, with team `FA`, for each player on a QB, RB, WR or TE weekly roster in the preceding season who is on no weekly roster in the imported season. It cites the preceding season's roster file, which the importer now loads as `previous_rosters`. Like a reviewed no-game record, it adds no observation and marks the player released. Each derived record cites the roster, snap or schedule file. An active player whose team is missing from the snap file, or a game without final evidence, stays `UNKNOWN` for review. The FTN participation feed is released after the postseason and cannot resolve current-week inactivity. [nflverse availability schedule](https://nflreadr.nflverse.com/articles/nflverse_data_schedule.html)

A team absent from the complete week's schedule receives a `BYE` record, which creates no game-stat observation. A schedule mismatch or ambiguous player identity stops preparation. The importer includes the available QB/RB/WR/TE roster pool; that pool is larger than a competition's eligible pool. `readImportHistory` requires the competition's complete list of needed provider IDs and blocks missing players, incomplete statistics or unresolved participation. It must never be called with just the players who happened to have a statistics row.

The 2025 week 1 rehearsal imported 950 roster records covering 16 games. It identified 596 players needing review. The 2026 week 11 preparation produced 663 records with 370 needing review. These are full roster-pool counts, not a claim that every competition player is unresolved. A week 12 preparation correctly remained unresolved when the statistics, snap-count and play-by-play feeds had only reached week 11.

## Game completion and timestamps

Automatic final-game evidence requires an `END_GAME` play-by-play marker and agreement with schedule scores. The marker lacks an exact wall-clock completion time in the inspected data. `finalObservedAt` therefore records when the source confirmed completion. It is a conservative upper bound on completion, not an invented game-end timestamp. History adapters use that bound and the import's retrieval time to prevent future evidence from entering earlier initialization snapshots. Historical backtests cannot pretend that a correction first observed today was available months earlier.

Source Eastern timestamps are converted with `America/New_York`, including daylight saving time. The schedule loader can synthesize its timestamp from local retrieval, so the manifest sets that source's `updatedAt` to null. The app says the source did not supply an update time. Source update times and local retrieval times are separate fields; neither alone proves a week's coverage is complete.

Each source manifest entry records its URL and SHA-256 of the cached RDS snapshot produced by the loader. That digest describes the archived local snapshot representation, not necessarily the upstream HTTP file bytes. Normalized chunk checksums cover exact UTF-8 bytes and are independently verified by the Worker. The compressed historical fixture retains the exact manifest and chunk bytes used by tests.

## Manual review

Copy the header in `examples/manual-player-status.csv` into a review file and add rows for players listed in `preview.json`. Supply exact provider player/game IDs, participation, `FINAL` game status, a UTC `final_observed_at`, every raw scoring field, an HTTPS evidence URL and a reason. The evidence must establish that particular game's status. Confirmed inactivity and `DID_NOT_PLAY` use explicit zeros. Accepted D09 treats confirmed active-but-unused participation as a zero observation. For a released player with no scheduled team game, use `NO_GAME`, leave game/status/final-time and raw-stat fields blank, and provide reviewed roster/schedule evidence. It adds no observation. Missing records still block settlement.

Run preparation with `--manual-csv` pointing to that file. Validation reports CSV row numbers and errors. Successful preparation produces a new artifact with `MANUAL` mode and a review preview. Review its exact import ID before sending it.

Upload that artifact using the separate manual credential and `--approved-import` followed by the reviewed ID. The server also requires that ID in the completion request. It records the configured credential owner, reason and evidence in immutable records. This is an operator credential boundary for step 5; account-based administrator login remains step 6. A CSV cannot supply or change the credential owner's identity. Manual approval completes a data import; it does not publish prices.

## Upload protocol

`POST /api/imports` registers a manifest. `PUT /api/imports/:id/chunks/:index` stages a chunk. `GET /api/imports/:id/preview` reports row counts and readiness issues. `POST /api/imports/:id/complete` creates the normalized database revisions and receipt in one D1 transaction. All four require a matching dedicated import credential. Automatic credentials cannot create or complete manual imports.

The content ID hashes the schema, mode, season/week, expected game IDs and ordered chunk checksums, separated by newlines. Retrieval time does not change that identity. Repeated identical content uses the first accepted manifest's provenance. Each artifact is limited to 48 chunks of 40 records, at most 96 KiB each; manifests are limited to 32 KiB. Checks reject missing chunks, duplicate players, conflicting game metadata, wrong weeks and incomplete expected-game coverage.

`COMPLETE` means the transport and revision snapshot are complete. It does not mean all players are ready for settlement. Readiness issues remain in the receipt, and settlement reads fail for affected required players. Incomplete uploads remain `STAGING` and are invisible to history reads. Rejections tied to a staged import record an error message; replaying the valid artifact can repair an interrupted upload.

Corrections create new content IDs and append-only statistics revisions. Source records, receipts and chunks reject updates and replacement inserts. Player and game tables are current metadata projections; newer retrievals can update them atomically. History and settlement use immutable import records, not those changing projections. Initial competition position classifications remain in their separate frozen initialization snapshot.

`GET /api/data-status` exposes only public freshness metadata for the market page. It reports NFL imports by default; `?league=NCAAM` reports basketball imports, and any other league returns 400. Import credentials grant no trading, cash or price-publication capability.

## GitHub Actions

A reviewed `NO_GAME` row records the player as unattached (`FA`). If the player is absent from the current weekly roster, supply `player_name` and `position` (QB, RB, WR or TE) in the manual CSV to add the explicit no-game record. Those two columns are optional for players already present. Review the exact generated import before uploading it with the manual credential. A newer accepted no-game record sets the player status to RELEASED, which blocks new purchases. Later source rows do not automatically reverse that administrative status; player management must review reactivation.

`.github/workflows/nflverse-import.yml` runs at 10:17 UTC Monday through Friday, with Tuesday retries at 13:37 and 16:37 UTC. It refreshes the two most recent started regular-season weeks so later corrections are collected. Manual dispatch accepts a specific season/week and defaults to preview-only execution. The job restores the R lockfile, checks mappings and keeps manifests, normalized chunks and previews for 30 days.

Configure repository variable `FPM_IMPORT_URL`, secret `FPM_IMPORT_TOKEN`, and variable `FPM_IMPORT_ENABLED=true` when a hosted endpoint is ready. Optional `FPM_SEASON` fixes the season; otherwise nflreadr selects it. Keep the manual credential out of the scheduled job. The gate defaults off. It was turned on for the schedule workflow on December 1, 2026.

GitHub schedules can run late or be dropped under load. Settlement must inspect real coverage and evidence instead of trusting the scheduled time. [GitHub scheduled-workflow behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

## Verification commands

The separate `.github/workflows/nflverse-schedule.yml` checks every 15 minutes behind `FPM_IMPORT_ENABLED`. It asks `/api/imports/schedule/due` first and starts R only when a refresh is due, with packages cached by renv.lock. Its manual `run_r` option runs the R steps regardless; the script still uploads only when due. It runs from the public repository joshdp34/fantasy-player-market. `nflverse-import.yml` is disabled there because both workflows share the gate; enable it separately with `gh workflow enable nflverse-import.yml`. GitHub disables scheduled workflows in a public repository after 60 days without activity. GitHub's own timer did not start this workflow once on December 1, 2026, so the five-minute market job starts it through the GitHub API when a refresh is due (see docs/SETTLEMENT.md). The workflow's timer remains as a backup; its due check prevents duplicate uploads. Set `FPM_SEASON` for that job. It fetches the season calendar every six hours, increasing to 15 minutes near kickoff, and uses `/api/imports/schedule`. Its successful retrieval time is separate from upstream freshness. See docs/SETTLEMENT.md.

`npm test` includes schema validation and content-ID checks. `npm run test:db` tests the real historical fixture, interrupted uploads, credential scope, manual approval, concurrent retries, atomic rollback and immutable correction replay in disposable D1 instances. `npm run test:r` checks the R mappings, timezone conversion and CSV errors.

`npm run test:r-upload` starts a disposable local HTTP/D1 test, invokes the real R uploader twice and verifies one completed import with 950 statistics revisions. It needs R and the locked packages. `npm run test:e2e` checks the market's data timestamps on desktop and mobile. None of these tests write to a hosted database.

## Basketball imports

D33 adds `fpm-hoopr-v1` (`src/shared/hoopr-contract.ts`) for men's college basketball. The routes, credentials, manifest, chunk checksums, preview and completion are the same as for the NFL; the schema version chooses the rules. A manifest names R and hoopR versions and up to 1,500 expected ESPN game IDs. Chunks hold up to 200 records in 256 KB, and an import has up to 48 chunks. The manifest body limit is 64 KB.

A record is one player's scoring week: the player (ESPN athlete ID, name, G/F/C position and ESPN team ID) and every game the team played that week. Each game carries its metadata and kind (regular season, conference tournament or postseason), the player's participation, minutes, the `did_not_play` flag, statistics and evidence. `PLAYED` needs minutes and statistics; zero minutes are allowed when a statistic is nonzero (D33 item 9). `DID_NOT_PLAY` needs the flag or zero minutes and is a zero-point observation (D33 item 7). `ABSENT` means the final box score has no row for the player and adds no observation (D33 item 8). `GAME_NOT_PLAYED` covers postponed and canceled games and adds no observation. `UNKNOWN` blocks the player. A team with no game that week gives its players an empty list. Only regular-season games produce observations or block settlement.

Completion stores players as `espn:<athlete ID>` with provider hoopR and league NCAAM, games as `espn:<game ID>` (`POST` season type for tournament and postseason games), and box score rows in `player_game_stats.stats_json`. Absent and unplayed games store no statistics row. Completion also stores each row's minutes in `player_game_stats.minutes` for the pool rule. `readHooprImportHistory` returns the history for required pool players. A required player with no record in a complete week appeared in none of its box scores and has no observation (D33 item 8), which covers the weeks before a player's first game of a season; unresolved rows still block the player.

A schedule snapshot belongs to a league. A basketball schedule sends `league: "NCAAM"`, `weekOneStartsOn` (a Monday), every Division I game with its week and kind, and `teams`, each team's ID, ESPN short display name and abbreviation; the body may be up to 1.9 MB. Team names go to `team_names` for display and are left out of the stored snapshot and its ID. `/api/imports/schedule/due` takes `league=NCAAM`; without it the NFL schedule is checked.

### The basketball importer

`npm run r:setup` restores hoopR 3.1.0 and its dependencies from renv.lock. hoopR numbers a season by the year it ends, so 2026 is the 2025-26 season and 2027 is 2026-27. To build one week:

```
Rscript --vanilla scripts/import-hoopr.R --season 2026 --week 10
```

The artifact goes to `artifacts/hoopr-2026-10` (manifest, chunks and `preview.json`). `--week` takes a comma-separated list, `--recent` picks the latest week that has started, `--cached` reuses the files in `.data-cache`, and `--upload` sends the artifact with `FPM_IMPORT_URL` and `FPM_IMPORT_TOKEN`. `--artifact DIR --upload` retries an upload without rebuilding. `npm run import:ncaam --` runs the same script; `Weekly update.cmd` uses it for the routine weekly upload (WEEKLY_UPDATE.md).

A week that ended before yesterday in Chicago reads the sportsdataverse release files (`load_mbb_player_box` and `load_mbb_schedule`), which arrive about 6 a.m. Central the next day. The current week reads each day's ESPN scoreboard for game statuses and each final game's box score through `espn_mbb_player_box`, so Sunday's games are available that night. `--source live` or `--source release` overrides the choice. On 2026-27 week 5 both paths built the same records apart from each game's confirmation time.

Week 1 starts on the Monday on or before the first regular-season game, and a game's week comes from its tip-off date in Chicago. ESPN labels conference tournament games regular season; the importer marks a regular-season game as a conference tournament game when it has a tournament ID and ESPN flags it as a conference game. In 2025-26 that gives 300 games from March 2 to March 15. Season type 3 is the postseason. Preseason exhibitions are left out.

The players are every Division I player seen in a box score this season through the week, with his latest team, name and position. A Division I team has an ESPN conference ID; players of other teams are left out. PG and SG map to G, SF and PF to F. A player whose rows never give G, F or C (ESPN's ATH or a blank) gets no record and is listed under `review` in `preview.json`. So is a player who changed teams during the week: his record follows the newer team, and the earlier team's game is not counted.

Each game of the player's team becomes one row:

- A postponed or canceled game is `GAME_NOT_PLAYED`. So is a game that never became final, once the season is over (D33 item 10): the importer reads the season more than a day after its last scheduled game, and the row cites `SEASON_ENDED` evidence. The Worker rejects that evidence for a game within a day of retrieval. During a season such a game stays `UNKNOWN`.
- A game that is not final, or a final game whose box score has no rows for the team, is `UNKNOWN`.
- No row for the player in the final box score is `ABSENT`.
- The did-not-play flag, or zero minutes with no statistics, is `DID_NOT_PLAY`.
- Minutes above zero with all six statistics, or zero minutes with a nonzero statistic (D33 item 9), is `PLAYED`.
- A flagged row with statistics, or a row missing minutes or statistics, is `UNKNOWN`.

`finalObservedAt` is the release file's upload time, or the time of a live read. In 2025-26 a week has about 5,700 players in 29 chunks, up to 6.2 MB. There is no manual CSV for basketball yet, so an `UNKNOWN` regular-season row blocks that player until one exists. `preview.json` lists those rows under `unresolved`.

`scripts/import-hoopr-schedule.R` uploads the season's schedule when `/api/imports/schedule/due?league=NCAAM` says it is due, or always with `--force`. `.github/workflows/hoopr-schedule.yml` runs it. That workflow has no timer: the market job starts it for an active NCAAM competition and passes the competition's season. A basketball schedule is due every six hours, since the release file changes once a day.

`npm run test:r` also runs `tests/r/hoopr-tests.R`, which builds a fictional week (`tests/r/hoopr-fixture.R`) covering each participation case. `npm run test:r-upload` builds that week with the real R script and uploads it twice to a disposable database. Set `FPM_HOOPR_ARTIFACT` to an artifact directory to have the same test upload a real week; 2025-26 week 10 (5,664 players) was accepted this way.
