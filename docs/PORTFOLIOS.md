# Portfolio queries

Step 9 adds authenticated portfolio, history and leaderboard reads. All amounts ending in `Cents` are integer cents except `averageCostCents`, which is the exact remaining basis divided by the share quantity and can be fractional. Percentage fields are display values; they never determine ties or ledger balances. Step 10's participant screens are described in PARTICIPANT.md.

## Current valuation

GET `/api/competitions/:competitionId/portfolio` returns the signed-in member's cash and holdings at the active published price version. A single SQL statement reads membership, current balances, all holding prices and realized sale gains. Its `priceVersionId` and database `asOf` timestamp identify that read. Missing held-player prices or failed cash/holding reconciliation prevent a partial valuation.

Holding value is quantity times the published price. Unrealized gain is that value minus remaining cost basis. Realized gain is sale proceeds minus the basis allocated by the executed trades, including D11's half-up partial-sale allocation. Fully sold positions still contribute realized gains. Total gain must equal both realized plus unrealized gains and portfolio value minus starting cash.

The response includes each holding's allocation and aggregate position allocations, with cash as a separate allocation. All allocations divide by the full portfolio value including cash. A zero denominator produces `null`. Average cost is informational; the exact remaining basis controls gains.

The existing `/my-portfolio` endpoint uses the same valuation query and includes its earlier `member` and holding-field names for the account page. It accepts no other-user selector. New screens should use `/portfolio`.

## Private history

GET `/api/competitions/:competitionId/trades` returns only the caller's trades, including their execution price version and allocated basis. Use `limit` from 1 through 100 (default 50) and the returned opaque `nextCursor` for another page. Ordering is descending execution time and trade ID. New trades can appear before the first page; pagination continues after the last returned trade without offset shifts. The endpoint rejects unknown query parameters and malformed cursors.

GET `/api/competitions/:competitionId/portfolio/history` returns the caller's published settlement snapshots in period order. These are historical cash/holding values at settlement, so selling shares afterward does not rewrite them. Each row identifies its published price version. Staged snapshots are excluded.

Active and suspended members can read these endpoints. Withdrawn members and outsiders receive no portfolio data. Membership scope is part of each data query, including queries with no results. Current holdings, trades and cost bases are private; leaderboards do not include them.

## Ranking baselines

D07 was approved November 26, 2026. GET `/api/competitions/:competitionId/leaderboard` accepts `window=season` (the overall ranking), `weekly`, `four-week`, `season-to-date` or `live`; the default is season. D37's `live` window values each member's cash and shares at the current live prices (D32), ranks by total value against starting cash, and adds `asOf`. It is read on request, never stored, and sends no share counts. Responses include the target `period`, `season` and `week`. Optional `priceVersionId` selects a published version in that competition. Omitting it uses the active published version. Unknown, staged and cross-competition versions return 404.

Season ranks compare total portfolio values. Season return compares each member's published value with their starting credit. Weekly return compares a settlement with the immediately preceding period's settlement. Four-week return compares it with the settlement four periods earlier. When a window begins at period 1, its baseline is starting cash. A week-5 four-week return therefore compares week 5 with week 1; a week-4 four-week return compares week 4 with starting cash.

Leaderboard rows carry each member's public `username` (D19), never the Google name or email. D22 adds `season-to-date`, which compares a settlement with the member's value entering that NFL season: the settlement before the season's first period, or starting cash when the season begins at period 1.

A window requires the member's join timestamp to be at or before every included period's opening time. Each included period must have a published settlement and a member snapshot. Missing or zero baselines produce `null` returns and ranks with an explanation. A late entrant remains eligible for season standings; their weekly/four-week results appear after they complete the required windows. A member without a published snapshot is shown as awaiting one. An initial price version has no fabricated settlement standings.

Ranking uses exact cent values for season results and BigInt cross-products of gain/baseline ratios for return results. Rounded percentages cannot create or break a tie. Shared competition ranks are 1, 2, 2, 4, with user ID ordering inside ties. Suspended members remain ranked. Responses identify the selected version and baseline period; clients should display that version's standings together and refresh if another response has a different version.

## Closed-period activity

GET `/api/competitions/:competitionId/periods/:periodId/activity` returns aggregate purchases, sales, net shares, volume and opening shares only after the period is completed and its settlement is published. It reads that version's immutable price inputs. Open, paused, locked and staged periods return 404. No endpoint exposes other members' current holdings or current-period demand.

## Verification

Unit fixtures check partial-sale basis, fully sold positions, losses, missing prices, exact ratio ties, zero/missing baselines and admission boundaries. Disposable-D1 tests check real trade/settlement valuations, private pagination, suspended reads, staged-data visibility, five-period ranking calculations and version selection. No database migration is needed for these reads.
