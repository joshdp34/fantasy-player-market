# Participant interface

Step 10 connects membership, research, trading and portfolio screens to the authenticated Worker APIs. Choose a username and join an open competition from Account, then open `/competitions` or select Open competition. Rankings show usernames, with Overall, Weekly, Four weeks and Season to date windows. In the offseason the rankings page labels the week-18 standings as final for that season. Each competition has dashboard, market, portfolio, rankings and rules routes under `/competitions/:competitionId`. Player research is at `/competitions/:competitionId/players/:playerId`.

## Published data

The dashboard displays current cash and marked holdings, season return, the last published weekly return, price movers and recent transactions. Rankings use published settlement snapshots. Open-period purchases and sales do not change those standings. Missing ranking windows and admission baselines have explicit explanations.

The browser loads the market version first, requests rankings for that version, and compares the portfolio and a final market read before displaying the group. It retries publication races up to three times. A refresh failure labels the previous values and disables new trades. Authentication or membership failures remove the private view. The competition and signed-in user scope the mounted view and trade recovery record.

Visible pages refresh every 30 seconds and on focus. The countdown uses the database clock and server cutoff. Cutoff, schedule expiry, market closure and suspension disable new previews in the browser; the Worker repeats authoritative checks at execution. Chicago time is used for displayed timestamps. Source retrieval and upstream update timestamps remain separate from price publication.

## Player research

The market filters by name, position, team and price range. Sorting includes those fields, weekly change, recent fantasy points, target price, value gap, closed demand and volume. Missing numeric values sort last. Value gap is `(target - posted price) / posted price × 100`.

GET `/api/competitions/:competitionId/market` adds player names, teams, eligibility, current period settings, server time and closed-period metrics to the published market response. No current demand or other members' holdings are returned.

GET `/api/competitions/:competitionId/players/:playerId` accepts an optional published `priceVersionId`. It returns price/target history through that version, its scored observations and their exact immutable raw-stat revisions. A separate current-week game comes from the latest stored schedule for the player's current team. An absent game does not imply a bye. Staged and cross-competition versions return 404; active or suspended membership is required.

Research shows the performance rating, target, smoothing, demand adjustment, applicable price bounds and positional fallback where used. History charts use native SVG with text summaries and expandable value tables. This small implementation does not need an additional chart dependency. Tables scroll within their panels on narrow screens and support keyboard access.

## Trade confirmation

Preview sends the requested side, player, whole-share quantity and published version to the Worker. An allowed preview shows cost or proceeds, remaining cash and resulting shares. Confirmation is a separate action. Changing inputs clears the preview; a changed published version requires another preview. Released players cannot be bought, but sales remain available when server rules permit them.

Before execution, the browser saves the exact confirmed request and its idempotency key in `sessionStorage`, scoped by user, competition and player. A synchronous lock suppresses duplicate button events. An uncertain network/server response keeps that request and displays Retry same trade. Reloading the player page restores it. Receipt recovery is still available after market closure or suspension. Keep the tab open while an outcome is unconfirmed: closing it discards session storage. If recovery storage cannot be read or written, the form does not send a new trade.

A known business rejection clears the request and requires a fresh preview. Authentication, CSRF, throttling and uncertain server failures keep it. A confirmed receipt clears the request and refreshes balances. A subsequent refresh failure reports that the trade succeeded and that balances need refreshing.

## Rules calculator

The public rules page uses default scoring/pricing settings. The competition rules page uses the current period's immutable settings. Both call `calculateWeeklyPrice` from the same pure engine as settlement. Scenario fields never update competition settings. The calculator supports one through three consecutive newest-first observations; initialization's no-history median remains an evidence-backed server operation. The reference scenario produces $65.23.

## Local operation

The public sample market contains fictional players and cannot execute trades. Participant pages require real authenticated membership and a published competition. Google and Turnstile credentials, the first administrator and hosted resources remain deployment configuration. No authentication bypass or competition seed data is added by step 10.

Browser fixtures intercept responses only in tests. The D1 browser journey routes browser requests through real Hono handlers using an isolated database and test session; it exercises purchase, locked settlement preview, publication, portfolio values and ranking eligibility. Separate browser cases exercise join requests, stale prices, lost responses and receipt recovery, read-only states, failed refreshes, calculator inputs and mobile layout. Database tests verify published research visibility and competition isolation.
