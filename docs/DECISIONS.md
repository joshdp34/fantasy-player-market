# Decision register

Updated November 26, 2026. Accepted decisions can guide implementation. Proposed decisions document a concrete recommendation; they do not change established rules. Resolve a proposal before implementing its dependent behavior. Unrelated development can continue.

## D01: Competition format

Accepted by the user on November 24, 2026: weekly rankings within the season competition only.

Use one season portfolio per participant per competition. Cash and holdings carry across weeks. Weekly rankings measure performance within that season portfolio. Do not create standalone weekly competitions or reset accounts each week. Season and trailing-four-week rankings remain in scope. Multiple separate season competitions remain possible through the competition model.

On November 26, 2026, D17 replaced the season boundary with a continuous competition. The no-reset rule and weekly rankings within one portfolio still apply.

## D02: Concentration calculation

Accepted by the user on November 25, 2026: divide the resulting position value by total post-trade portfolio value, including remaining cash. At zero fees, buying does not change total portfolio value at the execution prices. Evaluate the entire resulting position, not only the new purchase. Exactly 20% passes.

For example, a $10,000 portfolio may hold $2,000 of one athlete immediately after a purchase; $2,001 fails. Price appreciation may subsequently move an existing holding above 20%, but further purchases must pass the limit. Allow sales that reduce an excessive position.

Use this calculation in step 7 previews and execution.

## D03: Identity and membership

Accepted by the user on November 25, 2026: Google login, with competition join codes and administrator-approved membership. OAuth authenticates an account but does not establish one person per account; membership approval is the first-release enforcement procedure.

The first administrator's verified Google subject is deployment configuration, not a hard-coded account in source. The one-time bootstrap requires an explicit matching subject; the first person to sign in is not automatically an administrator.

On November 26, 2026, D19 replaced join codes and administrator approval with open sign-up. Google login and the administrator bootstrap are unchanged.

## D04: Late enrollment

Accepted by the user on November 25, 2026: allow late enrollment. Administrators can approve entrants while enrollment is enabled and the competition has not ended. Approval gives the usual $10,000 starting portfolio and eligibility for season standings. Weekly and trailing-four-week rankings require one and four complete applicable periods after admission. No partial-period ranking or retroactive performance is invented.

The immutable membership joined_at records approval time, not invitation or request time. Step 9 must compare that timestamp with period opening times to establish full-period eligibility. Closing enrollment or completing the competition prevents new requests and approvals; it does not remove existing members.

On November 26, 2026, D18 replaced the flat $10,000 credit with a percentile of existing portfolio values. Late entry stays allowed, and the full-period ranking requirements still apply.

## D05: Settings changes

Proposed: freeze scoring, pricing and trading limits when a period opens. Administrative edits create a future-period configuration. An open or settled period cannot be repriced by editing defaults.

Any change that makes existing prices invalid under new absolute limits needs an explicit transition policy. Do not silently clamp existing prices outside settlement.

Resolve before configurable competition management in step 11; immutable settlement snapshots are already required.

On November 26, 2026, the user chose to limit administrator settings to D18 starting cash for now. New competitions use the default pricing, scoring and trading limits, and the settings screen shows them read-only. A starting-cash change creates a new settings version that copies every other value; market periods keep the version they froze. D05 stays a proposal until pricing or scoring edits are needed.

## D06: Settlement approval

Initial implementation follows the source plan's preview/approval workflow: an administrator publishes an exact settlement preview. Scheduled jobs import data and prepare a candidate; they do not bypass approval.

Automatic publication is deferred. Enabling it later requires a recorded rule/configuration decision. Import permission must never imply permission to publish prices.

## D07: Ranking baselines

Accepted by the user on November 26, 2026: weekly return compares a published settlement with the preceding settlement; trailing-four-week return compares it with the settlement four periods earlier. Use the starting portfolio value when the window begins with the first period. Require complete applicable periods after admission. Missing or zero baselines produce an unavailable return. Compare return ratios exactly from integer cents and use shared competition ranks for ties.

Tie policy accepted by the user on November 25, 2026: use competition ranks (1, 2, 2, 4) and a stable display order within a tie. Compare integer-cent portfolio values without display rounding. The November 26 decision applies exact ratio comparisons to return rankings.

Step 9 implements these baselines. Overall season ranks use total portfolio value; season return uses each member's starting credit.

## D08: Disrupted games and market state

Accepted by the user on November 25, 2026: a postponed game keeps its original market period locked until it finishes and data becomes complete. A revised later kickoff does not reopen trading after the original enforced cutoff. Cancellation requires an explicit administrator resolution before settlement; never convert it automatically into an inactive zero.

Resuming a paused market can restore OPEN only before its deadline and only if no known game results would become available to traders. Do not create overlapping open periods to catch up after a delay. Define cancellation scoring before live play.

Step 8 implements these guards. Canceled games remain blocked until an explicit resolution policy is approved for the affected game.

## D09: Participation and player eligibility

Established: confirmed inactivity produces zero points; a bye adds no observation; missing data blocks settlement. nflverse remains the selected source.

Scoring policy accepted by the user on November 25, 2026: an active player with confirmed zero participation receives a zero-point observation for the team's completed game. A released player with no scheduled team game adds no observation. Both require explicit evidence; missing records or ambiguous participation still block settlement.

Trading policy accepted by the user on November 25, 2026: disable new purchases when an athlete is released, keep valuation/history, and allow existing holdings to be sold during otherwise open periods at the published price. Use separate buy/sell eligibility. No scheduled team game adds no observation only with explicit evidence; do not invent inactive games for an unsigned player.

The importer establishes participation using nflverse game evidence and an audited manual fallback. Step 8 implements accepted unused/no-game handling. Ambiguous evidence blocks settlement.

## D10: Positional median

Accepted by the user on November 25, 2026: calculate the median from eligible players of the same position who have at least one eligible historical observation at initialization. Calculate each member's rating first, using the specified renormalization for limited history. Exclude zero-history players from the reference cohort to avoid circular calculation. For an even-sized cohort, use the arithmetic mean of its two central ratings.

Freeze the eligible pool and position classification used at initialization. If no valid positional cohort exists, block initialization for administrator review instead of inventing a default price. Treatment of a later position change or newly added player needs an explicit effective period.

Implemented in step 4's initializeMarket function. The returned snapshot contains the full eligible pool, position classifications, contributing player ratings and source revisions. Later position changes or additions are still outside this initialization policy.

## D11: Partial-sale cost basis

Established: weighted-average cost basis.

Accepted by the user on November 25, 2026: round totalCostBasisCents * quantitySold / quantityOwned to the nearest cent, with positive halfway values rounded up. Subtract that exact allocation from remaining basis. Selling the final shares consumes the full remaining basis, avoiding stranded rounding residuals.

Example: a three-share position with 1,001 cents of basis allocates 334 cents to a one-share sale and keeps 667 cents for the remaining two shares. This policy affects realized/unrealized gain reporting; it does not change sale proceeds.

Use this allocation in step 7 previews and execution.

## D12: Future fees and adjustments

The first release uses zero fees and no dividends. Cash is introduced only by the one-time starting credit. No fee-rounding behavior, dividend processing, discretionary cash grants or transfers are authorized by the initial specification.

Before enabling a nonzero fee, define fee rounding, whether purchase fees enter cost basis, and treatment of a fee greater than sale proceeds. This is deferred functionality, not a blocker for zero-fee trading.

## D13: Suspension

Accepted by the user on November 25, 2026: suspended members cannot trade, but keep read access to their portfolio and their existing holdings continue to be valued. Disqualification from rankings is a separate audited administrator decision; suspension alone does not erase trades or cash.

Step 6 implements membership suspension/reactivation and an active-member guard for the step 7 trading endpoints. Step 11 can expand the administrator interface without changing this policy.

## D14: Opening time

Accepted by the user on November 25, 2026: administrator publication on Tuesday, or later if data is delayed, opens the next period immediately when it is safe to trade and its cutoff has not passed. Display the competition schedule in America/Chicago; there is no fixed opening hour. The actual cutoff remains the scheduled first kickoff, stored as an absolute UTC timestamp.

Step 8 implements this opening policy, with Chicago calendar conversion across daylight-saving changes.

## D15: Configuration validation

Implementation recommendation: require finite values, nonnegative weights totaling one within 1e-10, positive liquidity, 0 <= alpha <= 1, 0 <= lambda <= 1, 0 <= maxWeeklyChange < 1, positive cent-expressible absolute price bounds and nonnegative base/multiplier. Defaults already satisfy these checks.

These are proposed supported editor ranges, not new pricing parameters. Record the accepted ranges before allowing administrator customization; the default-only engine can be implemented first. Nonzero fees remain deferred under D12.

Step 4 uses these numerical guards inside the pure calculation functions; no administrator editor or configurable endpoint is enabled. The newest weight must also be positive so one-game histories have a nonzero applicable sum. Supported editor choices still need a decision before pricing or scoring can be edited. On November 26, 2026, the user chose starting-cash settings only (see D05), so D15 stays a proposal and no pricing editor exists.

## D16: R import execution

Accepted by the user on November 24, 2026: a scheduled R job in GitHub Actions imports nflverse data and sends validated results to Cloudflare. The application and database remain hosted on Cloudflare. The Sites plugin is excluded.

Use the nflverse R packages, including nflfastR for recomputation/analysis and nflreadr for loading published weekly statistics. DATA_PIPELINE.md documents that distinction and the runner-to-Worker boundary. Package pinning and actual source schemas will be verified during step 5.

## D17: Continuous competition

Replaced by D27 on November 27, 2026: one competition per league and season.

Accepted by the user on November 26, 2026: run one continuous competition with no fixed end, open to anyone who signs up. Keep the overall portfolio leaderboard and the weekly leaderboard. Start with the NFL; other sports come later (D20). Cash and holdings never reset.

Implemented November 26, 2026:

- Migration 0011 adds `competitions.continuous`. A continuous competition's `ends_at` is fixed at 9,007,199,254,740,991 (the largest exact integer), which keeps every existing end-time check valid without rebuilding the competitions table. Triggers prevent completing it, give it an end time, change its format after a published settlement, or skip a season.
- Settlement, lifecycle and published market reads take the season from the current market period. `competitions.season` is the current season and advances when the next season opens.
- After week 18 publishes, the competition stays ACTIVE. The completed week-18 period stays current, published reads report `OFFSEASON`, and trading is closed.
- After the next season's schedule is stored, an administrator opens week 1 with an explicit season number. Cash, holdings, cost basis and the week-18 prices carry over, and opening ownership is frozen from current holdings.
- Settlement history includes every settled week since initialization, across seasons.

Accepted by the user on November 26, 2026: the NFL market pauses after week 18 and stays locked through the playoffs. Postseason games produce no market period and no observations.

## D18: Percentile starting cash

Accepted by the user on November 26, 2026: a new member's starting cash equals the 25th percentile of all existing members' portfolio values at the time they join. The percentile must be adjustable.

Implemented November 26, 2026 in migration 0012:

- `competition_settings` has `starting_cash_percentile_bp` (default 2500, allowed 1 through 10,000) and `starting_cash_minimum_population` (default 50). `starting_cash_cents` is the fallback ($10,000). A change creates a new settings version and affects only later joins. It never changes an existing member's starting credit.
- The `starting_cash_quotes` view values each counted member at the competition's active published price version: cash plus quantity times published price. With fixed prices and zero fees, trades do not change these values during a period.
- The population is ACTIVE and SUSPENDED members with at least one executed trade. WITHDRAWN members are left out. The nearest-rank position is ceil(basisPoints * n / 10000) in integer arithmetic, with ties ordered by user ID. The result is one member's exact value in cents, so the ledger needs no rounding. A counted holding without an active price leaves the quote empty, which blocks admission.
- Both membership inserts read the quote in the same statement. The membership trigger rejects any other amount, and the existing ledger trigger credits it once. Concurrent joins cannot double-credit or read a partial population.
- An insert trigger writes an immutable `membership_funding_records` row with the method, settings version, percentile, minimum population, population, price version and amount. Memberships created before migration 0012 have no record.
- Season return continues to use each member's own starting credit as its baseline.

Accepted by the user on November 26, 2026:

- There is no floor or ceiling on the percentile amount.
- Accounts that have never executed a trade are left out of the population.
- The percentile applies only when the population has at least 50 members. Below that, new members receive the $10,000 fallback. The minimum count is a settings value, so it can change through a new settings version.

The 50-member minimum is counted on the same population as the percentile, which means members who have traded. This reading follows from leaving out accounts that never traded.

## D19: Open sign-up

Accepted by the user on November 26, 2026: anyone can create an account and take part.

Implemented November 26, 2026 in migration 0013:

- Keep Google sign-in from D03.
- Replace the join code and administrator approval with a self-service join. Joining creates the membership and its funding in one atomic operation and requires a join-action Turnstile token and the existing join rate limit.
- `joined_at` is the join time. Retrying a join returns the existing membership without new cash.
- Suspension under D13 remains the response to abuse. Administrators see each member's username, Google name and email. Tools for detecting suspected duplicate accounts are not built yet.

Accepted by the user on November 26, 2026: public rankings show a username that the user chooses, never the Google display name or email.

Implemented username rules: 3 to 20 letters, numbers or underscores starting with a letter; unique without regard to case; a short reserved list; required before joining; changeable up to five times per day with an audit entry; never removed once set.

Accepted by the user on November 26, 2026: Google is the only sign-in provider.

## D20: Additional sports

Accepted by the user on November 26, 2026: the first release covers the NFL, and other sports will be added later.

Accepted by the user on November 26, 2026: each sport is its own continuous competition with its own portfolio, cash, holdings, prices, leaderboards and starting-cash percentile calculation. Cash never moves between sports. Each sport also has its own importer, scoring settings and market cadence. Each competition already owns one current period, one price version and one lock state, so this fits the existing trading and settlement code.

Joining one sport does not enroll a user in another. Sports with games nearly every day need a market cadence other than locking at the first kickoff of the week; define it when that sport is added.

## D21: Season rollover pricing

Implemented with D17: initialization under D10 runs once, when the competition starts. Later seasons continue the weekly price update. History uses the three most recent eligible observations, which can span seasons, as GAME_RULES.md already allows. Released or retired players stay sell-only under D09.

Accepted by the user on November 26, 2026:

- A rookie or other newly added player opens at the median price for their position. Position changes take effect at the player's first game at the new position. These rules fill the gaps D10 left for later additions and position changes.

Implemented November 26, 2026 in migration 0014:

- An administrator requests an addition for an imported, unreleased QB, RB, WR or TE in the competition's league. The player joins the pool with no price, so no one can trade them. The next published weekly settlement prices them, and they trade from the period that settlement opens. The settlement's new price version is that period's opening price version, and its opening ownership includes the player at zero shares.
- The median comes from the prices in the active published version (the settled period's opening prices) of buy-eligible, unreleased players at the same effective position. Additions entering in the same settlement are left out. With an even count, use the mean of the two central prices in cents, rounded with JavaScript Math.round; the calculation stays in cents so the halfway case is exact. The median of bounded prices is always within the absolute price bounds.
- If a position has no priced players, settlement preparation stops with `POSITION_COHORT_EMPTY` for administrator review, as D10 does at initialization.
- A new player's history starts with the first week after entry. Earlier games, before the player was priced, add no observation, and their imports do not need the player's records. Until the player has an observation, weekly updates use the initialization's positional median rating, as for any player without history.
- A position change takes effect at the settled week whose frozen import lists the player in a game at a new position. Publication records it in `competition_player_positions`. Earlier observations, published prices and history stay as they are, and the price is not reset. The effective position decides positional medians for later entries and the fallback rating. Settlement no longer reads the import-updated `players.position`.
- Price versions have only INITIAL and SETTLEMENT kinds, so the offseason has no price publication. A player added during the offseason enters at the week-1 settlement and trades from week 2. The user accepted week-2 trading for offseason additions on November 26, 2026; pricing them for week 1 would need a new price version kind and a rebuilt price_versions table.

This median is the median published price. Initialization under D10 uses a median rating instead; that rule is unchanged.

## D22: Continuous leaderboards

The overall and weekly leaderboards are accepted under D17.

Implemented November 26, 2026, at the user's request to finish D22:

- The overall leaderboard (API `window=season`, shown as Overall) ranks total portfolio value at the active published version, with no end date. The API name predates D17 and is kept for compatibility.
- Weekly and trailing-four-week rankings follow D07 unchanged, including full-period eligibility after joining.
- During the offseason, the rankings page shows the week-18 standings labeled as the final standings for that regular season, and says rankings update after week 1 of the next season settles.
- The per-season leaderboard (`window=season-to-date`) ranks return within the target period's NFL season. Its baseline is each member's value entering the season: the previous season's final settlement, or starting cash when the season begins at period 1. The proposal said "since each season's first settlement"; measuring from the value entering the season keeps week 1 in the result. It uses the same D07 rules as the other return windows: exact ratio comparisons, shared ranks, and full-period eligibility, so a member who joins after the season's first period opens waits for the next season.

## D23: Automatic player pool

Accepted by the user on November 27, 2026: the pool holds every QB, RB, WR and TE who played last season, and players who start playing during a season are proposed as D21 additions. The source plan's pool of about 250 players was estimated to become roughly 350 to 450. The local import of all 18 weeks of 2025 on November 27, 2026 found 641 eligible players (82 QB, 166 RB, 251 WR, 142 TE), because a positive snap count on any unit, including special teams, establishes `PLAYED`. The user kept that definition and pool size the same day.

Implemented November 27, 2026:

- A player played in a season when the newest complete import for at least one regular-season week (1 to 18) records them as `PLAYED` in a game. Inactive, did-not-play, unknown and no-game records do not count.
- Filling a draft pool adds every imported, unreleased QB, RB, WR or TE in the competition's league who played in the season before the competition's first season. It needs a complete import for all 18 weeks of that season, so no player is missed because a week is absent. The server selects the players itself, in the same transaction that adds them, and writes a `POOL_FILLED` audit entry listing them. Players already in the pool stay. The administrator can still add or remove players before initialization.
- Imports do not record roster codes, so a player who retired after last season stays a candidate until an import marks them released. Review the filled pool before initializing.
- After initialization, the addition proposals list players outside the pool who pass the same position, league and release checks and played in the competition's current season. Proposals never add a player by themselves. An administrator adds each one through D21 with a reason, and it enters at the next published settlement at its position's median price.

## D24: Mid-season initialization history

Accepted by the user on November 27, 2026: a market that opens after week 1 prices players from the preceding regular season and the current season's weeks before the opening week. Before this, initialization read only the preceding season, so a week-13 opening would have ignored weeks 1 to 12.

Implemented November 27, 2026:

- Preparation needs one complete import for each of the 18 weeks of the preceding regular season and for each current-season week before the opening week. A missing week stops preparation with `HISTORY_INCOMPLETE`. A current-season week at or after the opening week, or a second revision of a week, stops it with `INVALID_HISTORY`.
- Each player's opening price uses their three newest eligible observations across both seasons, as GAME_RULES.md already allows. Games that kick off or finish at or after the opening week's cutoff, and revisions retrieved after it, are left out.
- A week-1 opening is unchanged and uses the preceding season only.
- D23 still builds the pool from the preceding season. Players who first played in the current season join through D21 additions after initialization.

## D25: Automatic participation evidence

Narrowed by D27 on November 27, 2026: only reserve lists and byes add no observation.

Proposed November 27, 2026, at the user's request, and accepted by the user as proposed the same day, including no observation for reserve lists. It replaces the evidence rules in docs/IMPORTING.md that said roster codes alone never establish participation.

Initialization needs resolved evidence for every pool player in every history week. For the 641-player D23 pool, the local imports leave 4,512 of the 11,538 player-weeks in 2025 unresolved, and another 4,055 of 7,692 in 2026 weeks 1 to 12. Manual review CSV rows cannot cover that many. The 2025 gaps break down this way:

| Weekly roster evidence | Player-weeks |
| --- | --- |
| Practice squad (`DEV`) | 1,272 |
| Game-day inactive (`INA`) | 1,038 |
| Reserve lists, including injured reserve (`RES`) | 790 |
| Active (`ACT`), no snaps and no game events | 451 |
| Released (`CUT`) | 88 |
| Other (`EXE`, or an active player with a statistics row but no events) | 6 |
| Team on bye; nflverse leaves bye teams out of the weekly roster | 637 |
| Not on any roster that week (before signing, after release or between teams) | 223 |

Every game involved has final-game evidence. The last two rows come from the cached 2025 weekly rosters and cover 860 of the 867 missing records; the importer writes no record for them, so they block initialization.

The proposal derives participation from the complete nflverse weekly roster and snap-count files for a final game. It never applies when the player has positive snaps or a positive game-event count, which already establish `PLAYED`.

1. Bye week: the player's most recent earlier roster record that season (or the next one, if none) names a team with no game that week. Record `BYE`, which adds no observation. This is the established bye rule; the change is inferring the team from the adjacent week.
2. Game-day inactive (`INA`): record `INACTIVE`, a zero-point observation, as GAME_RULES.md already requires for confirmed inactivity.
3. Active but unused (`ACT`), when the snap file lists the team's game and has no positive snaps for the player and the statistics have no events: record `DID_NOT_PLAY`, the D09 zero-point observation.
4. Not on the game-day roster (`DEV`, `RES`, `CUT`, `EXE`): record no observation, as D09 does for a released player with no scheduled team game. The recommendation treats injured reserve this way so a returning player is priced from games they played, not from weeks on a reserve list. The alternative is a zero-point `INACTIVE` observation, which would keep a long-term injury in the newest-three window until the player has three new games.
5. Not on any roster that week: record no observation for players who appear on a roster at another point that season.
6. Anything else stays `UNKNOWN` for manual review. That is about 6 player-weeks in 2025.

Each derived record cites the roster or snap source file and the status code as its evidence, and keeps the automatic import mode. A later manual or corrected import still replaces it as a newer revision. Weekly roster status is captured before the game, so a correction is possible when a player is activated late.

Accepting this replaces the statement in docs/IMPORTING.md that roster codes alone never establish participation. After implementation, every 2025 and 2026 week needs to be imported again.

On November 27, 2026, the user added the retired code (`RET`) to item 4. The first D26 import left 41 player-weeks in 2026 weeks 1 to 11 unresolved, all for 4 pool players listed as retired.

## D26: Snap-only games and players off every roster

Proposed November 27, 2026, and accepted by the user as proposed the same day.

After D25 and a fresh import of every week, the 641-player D23 pool has 1 unresolved player-week in 2025 and 41 in 2026 weeks 1 to 11. Two larger gaps remain, and both block initialization:

- 989 player-weeks in 2025 and 464 in 2026 have positive snaps, so the player played, but no row in the nflverse weekly player statistics file. "Complete raw statistics are missing" blocks each one. In the cached sources, most of these games had offensive snaps without a target, carry or pass (median 9 offensive snaps in 2025, 11 in 2026). About one in six had special-teams snaps only.
- 53 pool players appear on no 2026 weekly roster, so the 2026 imports have no record for them (583 player-weeks through week 11). Most are likely retired or unsigned.

The proposal:

1. Snap-only game: when a player has positive snaps in a final game, the statistics file has rows for that game, and it has no row for the player, record `PLAYED` with every raw statistic set to zero. The statistics file has a row only for players with a recorded event, so in a game it covers, no row means no recorded event. The evidence cites both files. If the statistics file has no rows for the game, the record stays unresolved, so a delayed statistics release is never read as zeros.
2. Off every roster: a player on a weekly roster in the preceding season and on no weekly roster so far in the current season gets `NO_GAME` for each current-season week, citing the roster file. As with a reviewed D09 no-game record, this adds no observation and marks the player released, which blocks new purchases until player management reactivates them. Their earlier games still price them.
3. The remaining few unresolved player-weeks stay in manual review.

Accepting it changes "missing statistics are not zeros" for the narrow case in item 1 and lets the importer, instead of a reviewer, assert item 2.

## D27: One competition per league and season

Accepted by the user on November 27, 2026. It replaces D17's continuous competition and narrows D25.

- Each league has one competition per season. An administrator still sets its parameters. A competition ends after its week-18 settlement; the next season is a new competition with new portfolios, not a rollover. The creation route rejects a second competition for the same league and season with `COMPETITION_EXISTS`, and new competitions are created with `continuous = 0`. Migration 0016 converted the existing 2026 NFL draft.
- A competition can open in the middle of its season. A player with no observations opens at their position's median, as D10 already provides.
- Only a reserve list (`RES`) or a bye adds no observation. Every other week a player did not play scores zero: game-day inactive, active but unused, practice squad (`DEV`), released (`CUT`), exempt (`EXE`), retired (`RET`), and absent from the week's roster while the last team played. This replaces D25 item 4 for those codes. A player on no roster all season (D26 item 2) has no team game, so they still add no observation and are released.

## D28: Orders while a week is locked

Accepted by the user on November 27, 2026. Between a week's trading cutoff and the publication of its settlement, members, including new members, can place buy and sell orders. Orders do not fill at the last completed week's prices, because the week's results would already be partly known. They fill when the settlement publishes and the next week opens, at that week's opening prices, through the normal trade checks. The market shows the last completed week's prices in the meantime. An order that no longer passes the checks fills the largest quantity that does, or is rejected with the reason. A member can cancel a pending order.

## D29: Simulated users

Accepted by the user on November 27, 2026. One hundred simulated users (`users.is_sim = 1`, migration 0015) are members of the local 2026 NFL competition and appear in its rankings. They were seeded as if they bought after the week-11 results and before the week-12 kickoff. Simulated user k (0 to 99) spent (100 − k)% of starting cash on the best-value players (opening performance rating per dollar) and the rest on random players, and they took turns in random order. The seed script is local only; see docs/SIMULATION.md.

## D30: Automatic enrollment

Requested by the user on November 27, 2026. A new account joins every active competition whose enrollment is open when it chooses its first public username, which completes registration; memberships need a username (D19). Each membership takes the D18 starting-cash quote and writes a `MEMBERSHIP_JOINED` audit entry with the reason "Automatic enrollment of a new account". Changing an existing username enrolls nobody, and an existing or withdrawn membership is left alone. After Google sign-in, a user with a username goes to the Competitions page; a new user goes to the account page to choose a username and then to Competitions.

## Step 1 status

Rule documentation and the reference fixture are complete. D01 and D16 record the user's answers. Remaining proposals are identified at their dependent build steps; they have not been silently approved. No new rule decision is needed to scaffold the app in step 2.
