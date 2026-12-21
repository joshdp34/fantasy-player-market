# Decision register

Updated December 8, 2026. Accepted decisions can guide implementation. Proposed decisions document a concrete recommendation; they do not change established rules. Resolve a proposal before implementing its dependent behavior. Unrelated development can continue.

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

## D31: Simulated users rebalance

Requested by the user on December 1, 2026. "Simulated trades.cmd" has every simulated user rebalance on the hosted site by the D29 rule: user k puts (100 − k)% of portfolio value into the best-value players at current ratings and prices and the rest into random players, making only the sales and purchases needed. An open market trades at once; a locked week places D28 orders. The local data copied to the hosted database includes the simulated users, so D29's local-only limit no longer applies to them. Queued orders now fill real members first, then simulated users, oldest first within each group, with at most 300 fills per market job and 100 in the publish request. Their trades count toward demand like any other.

## D32: Live prices before kickoff

Requested by the user on December 2, 2026. Formula `fpm-v2` replaces fixed weekly prices from the first period that opens after migration 0018. Until a week's cutoff, each trade moves its player's price. After the cutoff the price is frozen until settlement, and D28 orders still apply. This changes the rule that prices stay fixed during an open period, and it relaxes GAME_RULES.md's demand privacy rule for the price itself. Share counts stay private until the period settles.

- The live price is the opening price × (1 + lambda × D), where D = clip((B − S) / max(O, L), −1, 1) counts the shares bought and sold so far this week. It is rounded to cents with `Math.round` and kept within the week's 15% and $5 to $200 limits.
- Each share is priced at the live price it meets. A purchase pays the price before each share it adds, and a sale receives the price after each share it removes. Buying and immediately selling the same shares returns the same amount, and splitting an order does not change its total.
- Settlement takes P as the week's closing live price, calculates F = (1 − alpha) × P + alpha × T and skips the demand step. The 15% and $5 to $200 limits are measured from the opening price.
- D28 orders fill after publication, oldest first, through the normal trade checks, so each fill moves the price like any other trade. They start from the next week's opening price rather than all filling at it; otherwise an order could buy at the opening price and sell back at the price its own fill raised.
- A confirmed trade carries the previewed amount as a limit. A purchase that would cost more, or a sale that would return less, is rejected with `PRICE_CHANGED`.
- Concentration values the position at the price after the trade and the rest of the portfolio at current live prices. Portfolio pages and rankings still use published prices.

Migration 0018 adds settings version `fpm-v2` to each draft and active competition. A period keeps the settings it opened with, so a week already open when the migration runs finishes at fixed prices. The next period opens with the competition's active settings version.

## D33: Men's college basketball

Accepted by the user on December 8, 2026, for the planned men's college basketball competition. Under D20 it is its own competition with its own portfolios, cash, prices and rankings. The NFL rules are unchanged. docs/BASKETBALL_PLAN.md records the build; the 2026-27 competition opened on December 9, 2026.

- Data comes from hoopR (SportsDataverse), the R package that loads ESPN men's college basketball schedules and player box scores. The R importer in GitHub Actions stays the approved import path.
- Fantasy points use the Yahoo/FanDuel formula: FP = Pts + 1.2 × Reb + 1.5 × Ast + 3 × Stl + 3 × Blk − TO. There are no shooting, three-point or double-double terms.
- The pool covers all Division I schools (the 365 teams in ESPN's 31 Division I conferences in 2025–26) and players averaging 15 or more minutes a game.
- A player's rating uses their five most recent observations instead of three.
- Trading is open from Sunday night to Monday afternoon (America/Chicago). Outside that window members place D28 orders, which fill when the next window opens.
- The competition covers the regular season only and ends when the regular season ends. Postseason games produce no market period and no observations.

The December 8, 2026 sample of hoopR data (2025–26 and 2026–27 to date) supports these choices. Every final 2026–27 game through December 7 had player box scores, and the release files were rebuilt at about 6 a.m. Central the next morning. A player who did not play has an explicit `did_not_play` flag. ESPN athlete IDs stay the same when a player transfers. Applied to 2025–26, the rules give these results:

- The pool has 2,714 players with 10 or more games: 1,680 guards, 927 forwards and 107 centers.
- The median target price is $67, the 90th percentile $104 and the highest $163 at the current $10 + $3 × rating. Nobody reaches the $200 cap.
- The weekly share of ratings that move more than 15% falls from 57% with three games to 44% with five.

The user accepted these details the same day:

1. Rating weights. The five newest observations are weighted 5/15, 4/15, 3/15, 2/15 and 1/15, newest first. A player with fewer than five observations uses the weights for the games they have, renormalized to sum to one, as the three-game rule does. With no observations, the positional median applies.
2. Scoring week and cutoff. A week scores games that tip from Monday through Sunday, America/Chicago. Trading closes at the week's first scheduled tip-off, stored as an absolute UTC time, the same cutoff rule the NFL uses. Most Monday games tip at 5 p.m. Central or later, so the window usually closes Monday afternoon or evening. In 2025–26, 110 of 678 Monday games tipped between 10 a.m. and 4 p.m., mostly in November and December events, and those weeks close earlier.
3. Publication. After Sunday's last game is final, the importer reads the box scores directly from ESPN through hoopR's per-game functions instead of waiting for the release files, which arrive about 6 a.m. Monday. The latest Sunday tip in 2025–26 was 10:20 p.m. Central. The administrator publishes once the import is ready, and publication opens the next week at once. A late publication shortens that week's window. D14's Tuesday rule stays for the NFL.
4. Season end. The competition ends after the week containing the last regular-season conference games. Conference tournaments, which ESPN labels regular season, count as postseason and produce no market period and no observations. ESPN's 2026–27 schedule currently runs through March 7, 2027; conference tournaments are added later.
5. Pool threshold. A player qualifies with at least five games in the current season and an average of 15 or more minutes in those games. Players who qualify after initialization join through D21 additions at their position's median price.
6. Positions. PG and SG map to G, and SF and PF map to F. Rows labeled ATH or with no position go to manual review. Guards, forwards and centers each form a positional median cohort.

The user accepted two participation rules the same day, during phase 4 of docs/BASKETBALL_PLAN.md:

7. Zero minutes. A box score row with zero minutes and no `did_not_play` flag counts like `did_not_play`: a zero-point observation, as D09 gives an active-but-unused NFL player. In 2025–26 there were 728 such rows.
8. Absent players. A player with no row in his team's final box score, usually injured, redshirting or away from the team, gets no observation for that game, as D25 treats an NFL player off the game-day roster. A returning player is priced from the games he played.

The user accepted a third on December 9, 2026, during phase 5:

9. Zero minutes with statistics. A box score row with zero minutes, no `did_not_play` flag and at least one nonzero scoring statistic counts as a played game scored from those statistics. ESPN rounds a few seconds of play down to zero minutes; the statistics are real events. Item 7 still covers zero-minute rows whose statistics are all zero. In 2025–26 there were 59 such rows.

The user accepted a fourth on December 9, 2026, during phase 6:

10. Games that never became final. Once a season is over, a regular-season game with no final result counts as not played: no observation for anyone, as a postponed or canceled game. A season is over when the importer reads it more than a day after its last scheduled game. Eight 2024–25 games, in weeks 1, 3, 6 and 11, never became final in hoopR's release files and would otherwise block their players' history. During a season such a game stays unresolved.

## D34: No maximum share price

Accepted by the user on December 9, 2026, for the NFL and men's college basketball. Share prices have no maximum. The $5 minimum, the 15% weekly limit and every other pricing rule stay as they are, so a price can still rise at most 15% a week.

Migration 0024 lets a settings version store no maximum (`maximum_price_cents` NULL) and makes that the default. Each draft or active competition gets a new settings version without the cap. Under the settings-version rule, a period that is already open settles with the $200 cap it opened with, and the cap is gone from the next period on. Published prices and their replays keep the cap they used. A price of $200 can reach $230 the next week.

## D35: Players lock at their own games

Accepted by the user on December 14, 2026, for the NFL and men's college basketball. The whole market no longer locks at a week's first game. Each player locks at his team's first game of the week, and the week closes at its last game. Until a player locks, members trade him at his live price; after that his price is frozen until settlement, and members can place D28 orders for him, which fill after the week settles. A player whose team has no game that week, or who has no team, locks when the week closes. This replaces the rule that the week's first game is every player's cutoff, and it lets the D32 live price of a player move until his own lock.

- A team locks at the earliest start of its games that week. For NCAAM these are the games that count for the week (D33), so a postponed or canceled game locks nobody. An NFL game that is postponed, canceled or without a confirmed time locks its two teams at once, and a canceled game still needs an administrator resolution before settlement (D08).
- Locks only move earlier. A schedule refresh can move a lock earlier, and a player who changes teams takes the earlier of the two locks; nothing reopens a locked player.
- The market job sets every player's lock the first time it sees a period, then rechecks them every five minutes. Until the locks are set, every player locks at the week's first game, as before. Setting them is the one change that may move the week's close later and reopen a week that locked at its first game, which is how a week published after its first game still trades. A player missing from the locks after they are set cannot be traded that week.
- An order fills once the next week is open and its player is not locked. Simulated users (D31) trade open players and place orders for locked ones.
- Pause and resume work until the week closes. Resume no longer requires a week with no results, because games already played lock only their own players.

Migration 0025 adds `period_player_locks` and `market_periods.player_locks_at`, with triggers that stop a lock from moving later and allow the close to move later only while the locks are first set. On December 14 it applied to NCAAM week 8, which had opened locked, and NFL week 14 before its Monday night game.

## D36: Automatic publication

Accepted by the user on December 14, 2026, for the NFL and men's college basketball. The market job publishes a week's settlement as soon as its preview is ready and its publication time has come: at once for NCAAM, and Tuesday or later in America/Chicago for the NFL (D14). A preview is prepared only after a complete import for the week passes its checks, so the import is the step that starts publication. This replaces the rule that Cron prepares previews and only an administrator publishes. An administrator can still prepare and publish by hand, and a hand publication that comes first is kept.

The audit log records an automatic publication with no actor and the reason "Published automatically when the settlement was ready (D36)". Additions an administrator requests after the import enter at the following settlement, because the week has usually published by then.

## D37: Live rankings

Requested by the user on December 15, 2026. Rankings add a Live window that values each member's cash and shares at the market's current live prices (D32), the prices the market page shows, and ranks members by that total. Its return uses each member's starting cash. It changes with every trade and is the window the rankings page opens on.

- Live values are read on request and never stored. The published windows (overall, weekly, four weeks and season to date) still come only from published settlements, so this changes the rule that rankings show only published standings, not how those are calculated.
- A member's live total is public to other members, as published totals already are. Share counts, holdings and demand are used in the calculation and never sent.
- A holding with no price in the active version leaves that member unranked in the Live window rather than valued low.

No migration is needed.

## D38: Automatic resume after a fresh schedule

Requested by the user on December 21, 2026, after NFL week 15 stayed paused although its schedule had refreshed. A week that paused because its schedule went stale or could not be read reopens on the next market job once a fresh schedule arrives, a game is still to start and its publication time has come. This replaces the rule that only an administrator resumes such a week.

- A pause an administrator chose stays until an administrator resumes it. The market job checks the latest state change recorded for the week, and resumes only when that change was not a pause.
- The automatic resume writes a `MARKET_STATE_CHANGED` audit entry with no actor and the reason "Resumed automatically after a fresh schedule (D38)".
- It applies to both leagues. Player locks (D35) still decide which players can trade after the week reopens.

No migration is needed.

## Step 1 status

Rule documentation and the reference fixture are complete. D01 and D16 record the user's answers. Remaining proposals are identified at their dependent build steps; they have not been silently approved. No new rule decision is needed to scaffold the app in step 2.
