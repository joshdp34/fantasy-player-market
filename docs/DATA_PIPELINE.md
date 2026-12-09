# NFL data pipeline

Status: step 5 importer, authenticated upload protocol and gated GitHub workflow implemented November 25, 2026. See IMPORTING.md for the tested mappings, evidence limitations, commands and historical-week results. Hosted activation remains deployment work.

## Selected approach

Use nflverse data through R. The user selected a scheduled GitHub Actions R job on November 24, 2026. It sends validated statistics to the Cloudflare backend. The React app, trading API and D1 database remain on Cloudflare. Cloudflare scheduled handlers continue to enforce market processing and monitor settlement readiness.

Standard Workers do not provide a first-class R runtime. The chosen design runs R on the GitHub runner and TypeScript in the Worker; it does not depend on embedding R through WebAssembly. [Cloudflare language support](https://developers.cloudflare.com/workers/languages/)

## Package responsibilities

nflreadr::load_player_stats(seasons = season, summary_level = "week") reads published weekly player statistics. The output includes season/week and player identifiers. Filter the selected season type and game set explicitly. [nflreadr reference](https://nflreadr.nflverse.com/reference/load_player_stats.html)

nflfastR::calculate_stats(seasons = season, summary_level = "week", stat_type = "player") computes player summaries from nflverse play-by-play. Use it when recomputation or analysis is needed. Its season_type argument filters season summaries only; weekly output requires explicit regular-season filtering. Do not pass an incomplete play subset and treat its output as a complete game. [nflfastR reference](https://nflfastr.com/reference/calculate_stats.html)

Routine imports use the published weekly summaries. Both routes use nflverse data. The tested R 4.6.1, nflreadr 1.5.1 and nflfastR 6.0.0 dependencies are pinned in renv.lock and included in manifests. A real 2025 week 1 artifact has been uploaded twice through R and the Worker adapter to disposable D1 without duplicate observations. Current 2026 feeds were also inspected.

## Schedule and availability

nflverse documents player-stat updates nightly after game days and at some additional times. Weekly summaries describe the aggregation level, not a promise that data arrives only once per week. Corrections can arrive later in the week. Its separate FTN participation dataset is published after the postseason, so it cannot alone resolve current-week inactive players. [Data availability](https://nflreadr.nflverse.com/articles/nflverse_data_schedule.html)

The gated workflow runs at 10:17 UTC Monday through Friday and retries Tuesday at 13:37 and 16:37 UTC. It refreshes the two most recent started weeks and supports manual dispatch for recovery. GitHub warns scheduled workflows can be delayed or dropped under load; settlement must check actual freshness instead of assuming a job ran on time. [GitHub scheduled workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

## Import boundary

1. The R job loads the selected season's schedule, player metadata and weekly statistics. Use persistent provider IDs; never join on display names.
2. Validate required columns, unique player/game identities, numeric values and expected games. Resolve ambiguous missing rows separately from legitimate zeros. Preserve raw scoring components; do not send a provider's fantasy score as authoritative.
3. Emit a versioned JSON or CSV payload and manifest containing season, weeks/games covered, retrieval time, source update metadata when available, source checksum and package/schema versions. A retrieval timestamp alone is not proof that the source is current.
4. Send bounded chunks to an authenticated Worker import endpoint over HTTPS. Use a limited import credential stored as a GitHub secret. Avoid giving the job direct production D1 credentials. Server validation remains mandatory even when R has validated the same payload.
5. The Worker stages the import, verifies expected chunks and checksum, and marks it complete only when all records are valid. Retrying the same import must not duplicate game observations. An interrupted upload must not become settlement input.
6. Store append-only revisions and import outcomes in D1. A settlement references the exact approved revision set and its scoring/pricing snapshot. The importer cannot modify cash, execute trades or publish settlements.

Store the scoring components needed for passing yards/TDs/interceptions, rushing yards/TDs, receptions/receiving yards/TDs, all applicable fumbles lost and successful two-point conversions. Inspect actual files and field semantics before finalizing the mapping. Record every evidence-based participation status with its source.

## Incomplete data

An absent player row may indicate no offensive statistics, inactivity or missing data. Do not equate those cases. Use available nflverse evidence plus audited administrator CSV/status input when necessary. The confirmed-inactive rule stays in place, and unresolved evidence blocks publication.

Manual imports pass the same validation and revision rules as automatic imports. Identify the administrator and record a reason for corrections. A retry can repair an incomplete import; it cannot replace the frozen inputs of an already published settlement.

## Men's college basketball

D33 uses hoopR 3.1.0, the SportsDataverse R package for ESPN men's college basketball, pinned in renv.lock. `scripts/import-hoopr.R` reads the season's schedule and player box scores and builds an `fpm-hoopr-v1` artifact through the same import boundary; IMPORTING.md lists its mappings.

hoopR's release files are rebuilt about 6 a.m. Central the morning after a game day. A week that ended before yesterday reads them. The current week reads each game's box score directly from ESPN through hoopR's per-game functions, so a week can be imported after Sunday's last game instead of waiting for Monday's release (D33 item 3). A game the release schedule calls final but whose box score is missing stays unresolved.

The schedule workflow (`.github/workflows/hoopr-schedule.yml`) has no timer. The Cloudflare market job starts it while an NCAAM competition is active, and a schedule is due every six hours. Weekly statistics are uploaded from the administrator's computer with `Weekly update.cmd`; see WEEKLY_UPDATE.md.

## Step 5 completion check

Tests demonstrate a real historical-week import, a repeated import without duplication, rejected incomplete payloads and pricing replay from frozen revisions after corrections. Positive snap/game-event evidence is accepted; uncertain inactivity requires the audited manual path. Missing source rows never become zeros. Step 8 implements settlement publication/replay separately from import credentials; see docs/SETTLEMENT.md. Its lightweight R schedule workflow refreshes every six hours, increasing to 15 minutes near kickoff, behind the existing deployment gate.
