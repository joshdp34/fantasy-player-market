# Trading implementation

Step 7 implements authenticated preview, buy and sell endpoints. D02 (concentration), D11 (partial-sale cent allocation) and D09's released-player trading policy were approved November 25, 2026. The market lifecycle and settlement scheduler are step 8; the expanded trading interface is a later step.

## API

All routes are POST under `/api/competitions/:competitionId/trades`: `/preview`, `/buy` and `/sell`. They require a valid session, the exact application Origin and `X-CSRF-Token` from `/api/auth/me`. The existing account-write limit applies. The user ID comes from the session.

Every body contains `playerId`, `priceVersionId` and a positive whole-share `quantity`. Preview also takes `side` as BUY or SELL. Execution takes an `idempotencyKey`; its side comes from the route. Unknown fields, including a caller-supplied user, cash amount or execution price, are rejected. The request body limit is 8 KB.

Preview returns `allowed`, rule violations, the current price version, the average price per share (rounded half up) and total cost/proceeds in cents, `livePricing`, the current price (`quoteCents`) and the price after the trade (`nextQuoteCents`), resulting quantity and basis, remaining cash, portfolio value and resulting position value. Sales also return realized gain. A rule violation can still return a 200 preview with `allowed=false`; execution returns a 409 rejection. Missing membership returns 404, suspended membership returns 403, and expired authentication returns 401. A preview does not reserve a price or balance.

Execution returns the committed calculation with a trade ID and database execution timestamp. Retain the same request key when retrying an uncertain response. The same key and payload return the original response, including after the market closes. Changing the side, player, price version, quantity or limit under that key returns `IDEMPOTENCY_CONFLICT`. Under D32 the browser sends the previewed amount as `limitAmountCents`: a purchase that would cost more, or a sale that would return less, is rejected with `PRICE_CHANGED`. A request without a limit has the same fingerprint as before migration 0018. Keys are scoped to the signed-in user and competition. A stored receipt is a read, so a later suspension does not prevent retrieval; it still prevents new trades.

## Orders while a week is locked

D28 lets members, including new members, place orders between a week's close and the publication of its settlement, and D35 adds orders for a player who is locked while the week is open. POST `/api/competitions/:competitionId/orders` takes `side`, `playerId`, `quantity` and an `idempotencyKey`; a retry with the same key returns the same order. GET lists the member's orders, and POST `/orders/:orderId/cancel` cancels a pending one. Orders are refused for a player who can still be traded, for a player who cannot be bought or sold, and above the share limit. An order fills once the next week is open and its player is not locked.

Orders never fill at the locked week's prices. When an administrator publishes the settlement and the next week opens, the publish route fills up to 100 pending orders and each market job fills up to 300 more. Real members' orders fill before simulated users' (D31), oldest first within each group. Each fill is an ordinary atomic trade at the new opening prices with request key `order:<id>`, checked against the snapshot like any trade, except that it needs no live session because the member authorized it when placing it. An order that would break a limit fills the largest quantity that passes, and one that cannot fill at all is rejected with the reason. Filled, rejected and cancelled orders are immutable.

## Approved calculations

Concentration uses the entire resulting position divided by the total portfolio value after the trade, including cash. Under `fpm-v1` the values use the published prices. Under `fpm-v2` the position is valued at its price after the trade and other holdings at their live prices. Exactly 20% passes. Sales can reduce a position already above the limit. The 50-share limit applies to purchases. Missing held-player prices block valuation; they are never treated as zero.

Cash, prices and basis are integer cents. BigInt intermediates prevent multiplication and ratio rounding from changing a limit decision. Values outside JavaScript's exact integer range are rejected before database writes. Partial sales allocate basis times quantity sold divided by quantity owned, rounded halfway up. For 1,001 cents across three shares, a one-share sale allocates 334 cents. Selling the remainder consumes all remaining basis. Fees remain zero.

An explicit player status of RELEASED prevents new purchases and permits sales at the published price. `competition_players.buy_enabled` and `sell_enabled` allow separate direction controls. The existing `is_tradeable` flag is an administrative stop for both directions. No missing roster/statistics record is automatically interpreted as a release. Eligibility administration and reviewed status updates belong to later operator tooling; post-release scoring remains unresolved in D09.

## Transaction boundary

`readTradingState` reads the participant's cash and holdings together with the current period, published prices, eligibility and period settings in one SQL statement. Its JSON snapshot includes every holding used in portfolio valuation. Under `fpm-v2` it also includes each relevant player's opening ownership and net shares this period, read from `period_player_demand`, so a concurrent trade on that player changes the snapshot and forces a fresh calculation. The snapshot is server-side only; responses contain prices, never those counts or other participants' positions.

`tradeStatements` is an internal persistence primitive. Its caller must validate the trade proposal against that snapshot. At execution, the first statement reevaluates the same snapshot expression and compares the result with the validated inputs. It also checks the current session, active membership, OPEN period, opening time and deadline using database time. A failed check violates the named `trade_snapshot_current` constraint and aborts the batch.

The batch inserts the immutable trade and original response, writes the resulting holding, and inserts the cash ledger entry. The existing ledger trigger owns the cash update. Successful batches delete their temporary execution guard before committing. The response and trade record use the database execution timestamp.

When the snapshot comparison fails, execution reads fresh state and recalculates, up to four attempts. An intervening purchase can therefore turn a stale successful preview into an insufficient-cash or concentration rejection. A changed price version always requires a fresh client request. Receipt lookup before validation and after transaction failures resolves concurrent duplicate requests without a second trade. An exhausted retry loop returns `TRADE_STATE_CHANGED`; an unexpected database failure returns 503 with instructions to reuse the key.

[D1 batches roll back when a statement fails](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch). The deadline expression uses [SQLite's subsecond Unix timestamp](https://www.sqlite.org/lang_datefunc.html). Tests exercise both behaviors in disposable D1 instances.

## Current verification

Completed November 25, 2026: 120 unit tests, 61 D1 integration tests and 16 desktop/mobile browser regression checks pass. Type checking, lint, formatting and the production build pass. Migration 0008 is applied to the local development database.

Repository tests cover concurrent snapshot consumption, membership/market/eligibility changes, session revocation, a deadline passing after the snapshot read, scoped receipts, reconciliation and a failure injected into the final ledger write. Endpoint tests cover competing purchases/sales, duplicate and conflicting keys, replay after closure, validation, release restrictions, CSRF and rollback. Calculation tests cover exact concentration/share boundaries, cent allocation and overflow.

Run `npm run check` for the full type, lint, formatting, unit, D1 and build checks. `npm run db:migrate` applies migration `0008_trade_execution.sql`, which adds the transient transaction guard table and direction-specific eligibility columns. Test trades run only in disposable databases.
