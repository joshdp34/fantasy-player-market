# Game rules

Status: step 1 rule contract, November 24, 2026. Requirements below come from Initial_plan.txt unless identified as a proposal or an unresolved decision. The decision register is in DECISIONS.md. Proposed rules must not become production behavior without a recorded decision.

## Competition

Fantasy Player Market is a sports analytics competition using virtual money. Participants buy shares from a virtual exchange and sell shares back to it. A trade does not require another participant as a counterparty. There is no entry fee, wagering or real-money payout.

The first release covers NFL quarterbacks, running backs, wide receivers and tight ends, with approximately 250 eligible players. Multiple participants can own the same athlete. The liquidity parameter in the pricing model does not limit the supply of shares.

Each competition has its own membership, cash balances, holdings, prices and demand history. Future sports must fit the data model, but they are outside this release. The user selected weekly rankings inside a season competition: cash and holdings carry across weeks, with no standalone weekly competition or weekly reset. See accepted decision D01.

On November 26, 2026, the user accepted a continuous competition open to anyone (D17 and D19). Starting cash is now a percentile of existing portfolio values (D18). Each sport has its own portfolio (D20), and new players open at their position's median price (D21). The main rules in D17 through D22 are accepted; DECISIONS.md marks which implementation details are still proposals. D17's continuous season rollover, D18's percentile funding, D19's open sign-up with usernames and D21's new-player and position-change rules are implemented.

## Starting settings

| Setting | Initial value |
| --- | --- |
| Starting virtual cash | 25th percentile of traded portfolio values (D18); $10,000.00 (1,000,000 cents) until 50 members have traded |
| Minimum trade quantity | 1 whole share |
| Maximum shares in one athlete per participant | 50 |
| Maximum concentration at purchase | 20% |
| Minimum share price | $5.00 |
| Maximum share price | $200.00 |
| Maximum weekly price change | 15% in either direction |
| Transaction fee | 0% |
| Dividends | Disabled |
| Short selling | Prohibited |
| Margin and borrowing | Prohibited |
| Price publication | Once per market period |

Administrators will be able to configure the supported settings. Every settlement stores an immutable snapshot of its settings and formula version. The effective time of settings changes is decision D05.

## Account funding

Joining an eligible competition creates one membership and credits its starting cash exactly once. Record the credit in the cash ledger. Retrying a join must return the existing membership without adding cash.

Participants start with no shares. The starting portfolio value equals their starting cash. Additional deposits, withdrawals, transfers and administrator balance adjustments are not specified and must not be added to the first release by inference. Weekly cash resets are excluded by accepted decision D01.

Require one account per participant. D03 accepts Google login. D19 lets any signed-in user with a public username join an open competition directly. D04 allows late enrollment with season-standing eligibility, and D18 sets the starting cash for every new member; weekly and trailing-four-week rankings require one and four complete applicable periods after joining. D13 stops trading for suspended members but keeps their portfolio readable and valued. Ranking disqualification is a separate decision.

## Published prices

All trades execute at the current published price for the requested competition and athlete. Prices remain fixed throughout an open trading period. A preview is informational and does not reserve shares, cash or a price.

The pricing model in PRICING_MODEL.md defines initial prices and weekly updates. An execution request carries a price-version identifier. If that version is stale, reject it and require a fresh preview; do not silently execute at a different price.

## Buying shares

Inputs are the authenticated participant, competition, athlete, positive integer quantity, current price version and idempotency key. Cash, price and owned quantity come from the database, not browser-supplied totals.

At execution, require an active authorized membership, an OPEN market, server time strictly before the trading deadline, an eligible athlete and the current published price version. Validate enough cash, no more than 50 resulting shares in the athlete, and the concentration limit.

For quantity q, price p in cents and fee f in cents:

- Cost = q * p + f.
- New cash = old cash - cost.
- New quantity = old quantity + q.
- With the initial zero fee, new total cost basis = old total cost basis + q * p.

The complete cash/holdings mutation, immutable trade, ledger debit and idempotent result must commit together or all roll back. A failed validation changes none of them. Accepted D02 uses the entire resulting position divided by total portfolio value after the trade, including cash. Exactly 20% passes.

At the initial zero fee, whole shares multiplied by integer-cent prices need no monetary rounding. Reject quantities or totals outside the implementation's exact integer range. Nonzero fees require the additional rounding and cost-basis policy in D12.

## Selling shares

Require the same authorization, market, deadline, eligibility and price-version checks. The requested quantity cannot exceed the participant's owned shares. A sale must not be rejected solely because it reduces an already excessive concentration; this interpretation is recorded in D02.

- Proceeds = q * p - f.
- New cash = old cash + proceeds.
- New quantity = old quantity - q.
- Realized gain = proceeds - the cost basis allocated to the sale.

Use weighted-average cost basis as specified in the initial plan. Accepted D11 allocates total basis times shares sold divided by shares owned, rounded to the nearest cent with positive halfway values rounded up. Selling the entire position removes its full remaining basis. Cash proceeds always come from the executable price, independently of cost-basis reporting.

Commit the holdings change, immutable trade, ledger credit and idempotent result together. Accepted D09 blocks new purchases of released players but permits sales of existing shares during an otherwise open market at the published price. Explicit administrative trading stops still apply.

## Retries and concurrency

Scope an idempotency key to a participant and competition. The same key and same request return the original committed result. A reused key with different request contents is a conflict. Replaying a committed trade after the deadline returns its original result and does not execute a new trade.

Recheck every trade precondition within the atomic mutation. Concurrent requests must not overspend the same cash or sell the same shares twice. A conditional update that changes zero rows must not permit other trade writes to commit.

## Market schedule

The intended cycle is Tuesday publication and reopening, trading until the first NFL kickoff for that week, a locked market during the games, and the next Tuesday settlement. The kickoff comes from the NFL schedule; it is not hard-coded to Thursday. Store absolute timestamps in UTC and display the user's local time.

Only OPEN permits trading, and only while server time is strictly less than closes_at. At the deadline, trading fails even if the periodic task has not updated the displayed state. PAUSED, DRAFT, LOCKED, SETTLING and COMPLETED reject new trades.

Normal progression is DRAFT to OPEN to LOCKED to SETTLING. A successful publication finishes that period and opens the next eligible period, or marks the competition COMPLETED after its final period. A continuous competition instead enters the offseason after week 18, with trading closed until an administrator opens week 1 of the next season (D17). Incomplete data keeps trading closed. Administrator pause/resume must not bypass the deadline. Detailed postponement/cancellation and resume policies are D08.

Publication starts Tuesday in America/Chicago after final data is complete. Accepted D14 opens the next market immediately on administrator publication when its cutoff is still in the future; no fixed opening hour applies. A new period whose deadline has passed stays locked.

## Performance observations

| Situation | Treatment |
| --- | --- |
| Player participates and earns zero fantasy points | Add a zero-point observation |
| Team has a bye | Add no observation |
| Player is confirmed inactive for a scheduled game | Add a zero-point observation |
| Player is injured during a game | Use actual game statistics |
| Missing or incomplete data | Block settlement until resolved |
| Player changes teams | Keep the same player identity and performance history |
| Player is released | Keep existing shares; eligibility requires review |

Absence from a statistics file is not proof of inactivity. Do not invent zero values for unavailable data. Accepted D26 makes one exception: a player with positive snaps in a final game that the statistics file covers, and no row in that file, has zero raw statistics. Accepted D09 adds a zero observation for confirmed active-but-unused participation and no observation for a released player with no scheduled team game. Both require explicit evidence. BYE and INACTIVE are distinct states even when both produce no recorded offensive statistics. Accepted D25 takes that evidence from the weekly roster and snap counts for a final game: game-day inactive and active-but-unused players receive a zero observation, and players on a practice squad, a reserve list or no roster that week add no observation.

Use the three most recent eligible observations, not necessarily three adjacent calendar weeks. Confirmed inactive observations occupy a history slot. Never repeatedly append the same game when an import is retried. Initial pricing uses regular-season history available before competition start, including the previous regular season for preseason starts. Midseason history selection and postponed games must never introduce future information.

## Settlement

Require a closed trading period, completed relevant games and complete validated data. Freeze source revisions and scoring/pricing settings. Aggregate successfully executed buys and sells from the closed period. Use shares outstanding captured at that period's opening.

Calculate new prices and explanations, then value all portfolios against those new prices. Stage the resulting snapshots and rankings. An administrator can preview and approve a settlement; decision D06 records whether publication can ever be automatic.

Publish the complete version atomically. Until publication, participants see the preceding complete price/standing version. Settlement changes marked portfolio value, not participant cash or share counts. There are no dividends or settlement fees in the initial rules.

One competition period can publish only one settlement. A repeated request or resumed job cannot compound the price movement, duplicate snapshots or create a second next period. The final competition valuation follows the same rules, after which trading stays closed.

Freeze all inputs used for a published settlement. Later source corrections can inform future performance calculations but cannot rewrite past trades, published prices or historical snapshots. A replay of an old settlement must use its original data and configuration.

## Valuation and ranking

Portfolio value in cents is V = cash + sum(quantity * published price). Return in percent is 100 * (V - V0) / V0, where V0 is the participant's starting portfolio value. The winner has the highest total portfolio value at the competition's end.

Display available cash, current holdings, realized/unrealized gains, allocation and weekly portfolio history. For an open position, unrealized gain equals its marked value minus its remaining cost basis. Percentage formatting must not change ledger arithmetic or ranking comparisons.

Provide overall-value, weekly-return and trailing-four-week-return rankings for the same season portfolio. Accepted D07 ties use exact cent values and shared competition ranks (1, 2, 2, 4), with stable user ordering. On November 26, 2026, the user approved weekly baselines from the preceding published settlement and four-week baselines from four periods earlier. Use starting cash when a window begins at period 1, require full periods after admission, and report missing/zero baselines as unavailable. Compare return ratios exactly before display rounding. Separate weekly competitions are outside the selected scope.

## Information visibility

Publish aggregate demand only after a trading period closes. Current-period aggregate buys, sells and ownership must not leak through API fields or market filters. A participant can always see their own trades and holdings. Show source timestamps and label data that has not yet been settled.

The rules page explains the scoring formula, price restrictions, trade restrictions and settlement example. Its calculator uses the same pricing module as the backend. Prices and other screenshots in Initial_plan.txt are illustrative, not seed records.

## Step 1 acceptance

The rule contract records every defined balance-changing operation and distinguishes unresolved policies in DECISIONS.md. PRICING_MODEL.md and the JSON fixture specify the supplied pricing example. Step 1 does not implement trading, install packages or deploy services. Dependent rule decisions remain explicit until answered.
