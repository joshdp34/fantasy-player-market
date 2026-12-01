# Market settlement

Step 8 implements initial market publication, deadline enforcement and weekly settlement in `src/worker/settlement`. Migrations 0009 and 0010 add processing leases, immutable inputs and schedule snapshots. The Market administration page (/admin/:competitionId/market) has administrator screens for these APIs; see Administrator screens below. docs/ADMINISTRATION.md covers competition creation, settings and the draft pool.

## Opening the first market

A draft competition needs a settings version, its complete eligible player pool and a fresh season schedule. Prepare all 18 weekly imports from the preceding regular season. A mid-season opening also needs every current-season week before the opening week (D24). Required players need participation or explicit bye/no-game evidence for every week. Missing records cannot imply a zero-history player. A no-history attestation records a player ID, an HTTPS evidence reference and a reason; contradictory imported game evidence rejects it. Initialization uses the accepted frozen positional-median cohort and blocks empty cohorts.

Administrator requests require the same-origin session cookie, Origin and X-CSRF-Token used by account administration. Under `/api/admin/competitions/:competitionId/market`:

- POST `/initialize` accepts `week`, 18 `historyImportIds`, and `noHistory` attestations. The response contains an immutable preview ID and calculated initial prices.
- POST `/initialize/:previewId/publish` accepts a nonempty `reason` after review. It atomically publishes prices, freezes zero opening ownership, activates the competition and opens its first period. Repeating the same preview returns its original result.
- Changed settings, player classifications or schedule invalidate an initialization preview. Opening requires a future cutoff, fresh schedule and no games underway.

D27 lets a competition open at the current week after its cutoff, when the next week's cutoff is still ahead. The initialization screen lists that week as locked. Its market period opens one millisecond before the cutoff and starts `LOCKED`, so members who join afterward are not ranked for that week, and members place D28 orders until the week settles. History still stops before the opening week; revisions retrieved after the cutoff count.

## Schedule and market state

Cutoffs are the earliest kickoff in the NFL week. Times are stored as UTC milliseconds; clients receive `America/Chicago` for display. DRAFT can open or lock; OPEN locks at cutoff; LOCKED enters SETTLING; publication makes the old period COMPLETED. PAUSED prevents trading. Administrator pause/resume is available only before cutoff; resume also requires fresh schedule evidence and no results. A later reschedule never extends an enforced cutoff.

`scripts/import-schedule.R` loads the complete regular-season calendar with the pinned nflreadr package. The GitHub workflow checks every 15 minutes, fetching when six hours have elapsed or every 15 minutes within six hours of a kickoff. It uses the existing import credential and `FPM_IMPORT_ENABLED` gate. Set `FPM_SEASON` explicitly for the competition. The retrieval timestamp records a successful fetch; it does not claim when the provider last changed its data.

GET `/api/imports/schedule/due?season=2026` and POST `/api/imports/schedule` require an import credential. The body records season, retrieval time, HTTPS source, `complete: true`, and game IDs, weeks, teams, UTC kickoffs and statuses. Scores alone never establish final status. Weekly settlement requires matching final-game evidence from the completed statistics import for every game in the calendar. Missing kickoff information, postponed or canceled games block settlement. An administrator must resolve a cancellation under a separately approved policy.

Schedule storage tightens earlier cutoffs and closes unsafe markets in the same database transaction. Cron also refreshes deadlines. Near kickoff, schedule verification expires after 30 minutes; farther away it expires within 12 hours. Every trade checks the persisted cutoff and verification expiry inside its atomic transaction. Scheduler delays cannot permit trading after either timestamp.

POST `/pause` and `/resume` accept a reason and write an audit entry. Resuming cannot extend a deadline. GET `/status` reports the current period, recent previews and job diagnostics for administrators. GET `/overview` reports the competition season, the current period, whether the market is in the offseason, whether players can be added, and next-season readiness. Readiness names the reason the season cannot open yet: no schedule, an unresolved week 1, a passed cutoff, a game no longer scheduled or a stale schedule. It is advisory; opening the season checks every condition again.

## Preparing and reviewing a week

POST `/prepare` accepts the locked `periodId`. Repeating it resumes preparation. GET `/previews/:previewId` returns the exact frozen calculation and checkpoint. The default invocation writes at most two chunks: up to 20 player prices with their observation links per chunk, or 50 portfolio snapshots per chunk. A READY result can be reviewed before publication.

Preparation claims a 60-second database lease with an ownership token and generation. Renewal, release and every write check that ownership. An expired worker cannot overwrite a replacement worker's progress. Each chunk and its checkpoint commit together. A failed chunk leaves the previous checkpoint available for retry.

Inputs capture the immutable initialization, period settings, selected complete weekly revisions, current calendar, opening ownership, closed-period purchases/sales, membership and holdings. Initial calculation snapshots retain each player's newest three raw observations; all preceding imports remain stored for provenance. Weekly inputs reference the compact initialization facts needed for replay, without copying its full explanation twice. A single SQL snapshot is compared again in each preparation batch and during publication. Corrections or late admission require a fresh preview. The old immutable preview remains available for inspection. Cash and holdings must reconcile with their transaction records.

Confirmed active-but-unused players receive a zero observation with reviewed manual evidence. Released players with explicit no-game evidence add no observation. Missing records or statistics block calculation. All held players receive prices; suspended members receive valuations. Portfolio values use integer cents, with shared competition ranks (1, 2, 2, 4) and user ID ordering within ties. Step 9 calculates weekly/four-week returns from published snapshots under the accepted D07 baselines; see docs/PORTFOLIOS.md.

## Publication

POST `/previews/:previewId/publish` accepts a reason. Publication is available from Tuesday midnight in America/Chicago following that week's first kickoff, after games and data are complete. The boundary uses daylight-saving-aware calendar conversion.

One guarded D1 transaction publishes the staged version, completes its period, updates the competition pointer and creates the next period with frozen opening ownership. It opens immediately only when its cutoff is still in the future, the schedule is fresh and no game is underway. A missed cutoff produces a locked next period. Week 18 completes a season competition. A continuous competition (D17) enters the offseason instead; see below. Competing publishers cannot create duplicate periods or price changes; retrying the successful preview returns its receipt.

GET `/api/competitions/:competitionId/market` requires active or suspended membership. One SQL statement returns prices and standings from the same published version. Preparation failures leave the previous version visible. This endpoint never exposes current-period aggregate demand.

## Continuous competitions

D27 replaced continuous competitions on November 27, 2026: new competitions cover one season and complete after the week-18 settlement. The rest of this section describes the earlier behavior, which applies only to a competition created with `continuous = 1`.

A competition with `continuous = 1` carries one portfolio across NFL seasons. Its `ends_at` is 9,007,199,254,740,991, and migration 0011 rejects any other end time, a COMPLETED status, a format change after a published settlement, and a season change that is not the next season's opening.

Publishing week 18 keeps the competition ACTIVE and creates no new period. The completed week-18 period remains current, its settlement prices remain active, and GET `/api/competitions/:competitionId/market` reports `OFFSEASON`. Trades are rejected because no period is OPEN. Cron has no locked period to prepare. Postseason games create no period or observation.

To start the next season, store its complete schedule (`FPM_SEASON` set to the new season for the R schedule workflow), then POST `/next-season` with `season` and a `reason`. The season must be the competition's current season plus one, week 1 must have a future cutoff, a fresh schedule and no games underway, and the current period must be the published week-18 settlement. One guarded transaction creates the week-1 period with the next period number, uses the week-18 settlement as its opening price version, freezes opening ownership from current holdings, advances `competitions.season`, opens trading and writes a `SEASON_OPENED` audit entry. The period ID is `season:<competitionId>:<season>`, so retrying a successful request returns the same period.

Weekly settlement reads one completed import for every week from the initialization week through the current week, across seasons, and selects each player's three newest eligible observations from that history. Each settlement therefore reads more imports as seasons accumulate. Weekly and four-week rankings compare consecutive period numbers, so week 1 of a new season compares with the previous season's week-18 settlement.

## Player additions and position changes

POST `/players` with `playerId` and `reason` requests a D21 addition for an imported, unreleased QB, RB, WR or TE in the competition's league. The player joins the pool unpriced and cannot be traded. Repeating the request returns its status. The next weekly preview prices each pending addition at the median of the settled period's opening prices for buy-eligible, unreleased players at the same position, and publication records the entry period. The player trades from the next period. An addition requested in the offseason enters at the week-1 settlement. An empty cohort stops preparation with `POSITION_COHORT_EMPTY`. GET `/players` lists the competition's additions with their status and reason. With `search` (up to 50 characters, matched literally against name or player ID) it also returns up to 20 imported, unreleased QB, RB, WR and TE players in the league who are not in the pool.

Imports for weeks after a player's entry must include that player's records; earlier imports do not. When the current week's frozen import lists a pool player in a game at a new position, the preview reports the change and publication records it from that week. Settlement uses these effective positions, so an import that updates the `players` projection does not change the frozen pool or invalidate earlier settlements.

## Administrator screens

The Market administration page shows the market state for its competition; the account page links to it. In the offseason it shows the next season's week-1 cutoff in America/Chicago time, or the reason the season cannot open. Opening needs a reason and a second confirmation, because it carries every member's cash and holdings into week 1 and cannot be undone. Player additions use a search of imported players and a required reason; the list of requested additions shows whether each player is waiting for the next settlement or the season and week it entered.

Before initialization, Market initialization shows the pool by position, how many of the preceding season's 18 weeks and of the current season's weeks before the selected opening week have a complete import, and the weeks whose cutoff is still ahead. It always uses the newest complete revision of each week. An administrator adds no-history attestations (player, HTTPS source and reason), prepares a preview, and reviews the positional medians and every opening price, including which players use the positional median. Publication needs a reason and a second confirmation. Recent previews can be reopened, and a published preview is marked as published.

After initialization, Weekly settlement shows the current period and offers preparation once the market locks. Preparation writes at most two chunks per request, so the screen repeats the request until the preview is READY, up to 100 times; an unfinished preview says where it stopped. The review lists every price with its previous value and change, D21 entries at their position median, position changes, and the top ten standings by public username. Publication needs a reason and a second confirmation, and the button stays disabled until the preview's Tuesday publication time.

These screens use four read routes in addition to the preparation and publication APIs. GET `/initialization` returns the pool, the selected history imports, the opening weeks and recent previews. GET `/initialize/:previewId` summarizes a stored initialization preview. GET `/previews/:previewId` returns the settlement preview with player names and member usernames. GET `/status` includes the period's season. None of them change market state.

## Scheduled processing and recovery

Wrangler configures `*/5 * * * *` in each environment. The scheduled handler refreshes current deadlines and advances up to five locked/settling periods, selecting the least recently attempted first. A period is attempted only when its week has a completed import and one of these holds: it has no earlier attempt, its preparation is still writing chunks, a completed import or schedule arrived since the last attempt, or an hour has passed. POST `/prepare` is never delayed. This limits D1 row reads: one attempt reads every settlement input. The handler records attempts and readiness errors in job checkpoints. It never publishes prices. No hosted schedule runs until deployment.

For missing data, import a complete corrected revision and prepare again. For an interrupted chunk, repeat preparation. For a stale lease, retry after its 60-second expiry. For changed preview inputs, review the new preview before publishing. For a failed publication, the transaction rolls back; retry the same preview if inputs remain current. Retain immutable published history when recovering.

Disposable-D1 tests exercise complete simulated weeks, interrupted chunks, failed publication, concurrent publishers, lease takeover, stale inputs, late membership, released/unused players, delayed games, elapsed cutoffs, final-season completion and private published reads. R tests cover schedule conversion and manual evidence; unit tests cover Chicago daylight-saving boundaries.

Implementation references: [Cloudflare D1 batch transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch), [D1 row and query limits](https://developers.cloudflare.com/d1/platform/limits/), [Cloudflare Cron configuration](https://developers.cloudflare.com/workers/configuration/cron-triggers/), and [nflreadr schedule loading](https://nflreadr.nflverse.com/reference/load_schedules.html).
