# Participant interface

Step 10 connects membership, research, trading and portfolio screens to the authenticated Worker APIs. Choose a username and join an open competition from Account, then open `/competitions` or select Open competition. Rankings show usernames, with Live, Overall, Weekly, Four weeks and Season to date windows; the page opens on Live (D37). In the offseason the rankings page labels the week-18 standings as final for that season. Each competition has dashboard, market, portfolio, rankings and rules routes under `/competitions/:competitionId`. Player research is at `/competitions/:competitionId/players/:playerId`.

## Published data

The dashboard displays current cash and marked holdings, season return, the last published weekly return, price movers and recent transactions. The Live ranking values members at the current live prices and changes with every trade. The other rankings use published settlement snapshots, and open-period purchases and sales do not change them. Missing ranking windows and admission baselines have explicit explanations.

The browser loads the market version first, requests rankings for that version, and compares the portfolio and a final market read before displaying the group. It retries publication races up to three times. A refresh failure labels the previous values and disables new trades. Authentication or membership failures remove the private view. The competition and signed-in user scope the mounted view and trade recovery record.

Visible pages refresh every 30 seconds and on focus. The countdown uses the database clock and server cutoff. Cutoff, schedule expiry, market closure and suspension disable new previews in the browser; the Worker repeats authoritative checks at execution. Chicago time is used for displayed timestamps. Source retrieval and upstream update timestamps remain separate from price publication.

## Price over time

The player page's price history card has a second chart: the player's price over the last 24 hours, the past week (the default) or all time. The line steps at each change, because a price holds until the next trade or publication. GET `/api/competitions/:competitionId/players/:playerId/prices` builds the path on the server from each published price and, in `fpm-v2` weeks, the live price after each of the player's trades (`src/shared/price-path.ts`). It returns times and prices only, and drops events that leave the price unchanged, so it shows nothing the live price did not already show at the time. A range starts with the price in effect at its start and ends at the server's current time. Times are shown in Central time, and the exact values are in a table under the chart.

## Price ticker and column descriptions

A strip under the header scrolls each position's 20 biggest price moves since last week, in the sport's position order (QB, RB, WR, TE or G, F, C), then repeats. A move compares the current price (the live price in an `fpm-v2` week) with last week's published price, so it includes the last settlement and any movement this week. Players with no earlier price or no change are left out. It follows the competition on screen, or the member's first active competition on other pages, and is hidden for visitors and accounts without a competition. GET `/api/competitions/:competitionId/ticker` returns only the selected movers, never share counts. The strip refreshes every five minutes while the tab is visible. It pauses on hover or focus and has a Pause button; with reduced motion it stays still and scrolls by hand.

Market and portfolio column headings show a description on hover, keyboard focus or tap, and Escape closes it. The description is fixed to the window so the scrolling table cannot cut it off, and screen readers read it as the heading's description. Each heading in the market and Your holdings is also a button that sorts the table by that column (`src/client/table-sort.ts`). The first press sorts text A to Z and numbers highest first, and a second press reverses it. Your holdings opens sorted by return, highest first. Missing values stay last, ties go by name, and `aria-sort` marks the sorted column.

Both tables have a Team column. The market also has a Locks column with each player's lock time this week, or Locked once his team's first game has started (D35), and a Tradable now filter. A locked player's page shows the order form instead of trading, and the market header shows when the week closes at its last game. Hovering over or focusing a player's name in either table shows the fantasy points from each game behind the current price, newest first, with each game's Central date: up to three for the NFL and five for basketball (`src/client/components/RecentPoints.tsx`). A player priced from the positional median shows that there are no counted games yet. Your holdings takes each player's team and games from the market response, which uses the same published price version.

## Player research

The market filters by name, position, team and price range. Basketball teams are stored as ESPN team IDs and shown by name; the team filter lists names A to Z, and the Team column sorts by name. The market opens sorted by price, highest first. Each column heading sorts the table the same way as Your holdings; Reset filters also restores the price sort. Missing numeric values sort last. Value gap is `(target - posted price) / posted price × 100`.

GET `/api/competitions/:competitionId/market` adds player names, teams (`team` is the stored code and `teamName` the stored display name, null when there is none), eligibility, current period settings, server time, each player's `locksAt` and closed-period metrics to the published market response. No current demand or other members' holdings are returned. Prices come back as separate rows in the same D1 batch as the rest of the response, because hosted D1 cannot build one string of several megabytes for a 2,500-player basketball pool. Their explanations leave out the scored observations, which the player endpoint returns. Each row instead has `recentGames`, the points and start time of each observation behind the price, newest first.

GET `/api/competitions/:competitionId/players/:playerId` accepts an optional published `priceVersionId`. It returns price/target history through that version, its scored observations and their exact immutable raw-stat revisions. The response's `teamName` is the team's stored name, and `games` lists the current week's games for the player's current team from the latest stored schedule, ordered by start time, with `homeName` and `awayName` when the teams have stored names. An NFL week has at most one; a basketball week can have several, and tournament games are marked as not scored. An absent game does not imply a bye. Staged and cross-competition versions return 404; active or suspended membership is required.

Research shows the performance rating, target, smoothing, demand adjustment, applicable price bounds and positional fallback where used. History charts use native SVG with text summaries and expandable value tables. This small implementation does not need an additional chart dependency. Tables scroll within their panels on narrow screens and support keyboard access.

## Trade confirmation

Preview sends the requested side, player, whole-share quantity and published version to the Worker. An allowed preview shows cost or proceeds, remaining cash and resulting shares. Under `fpm-v2` (D32) it also shows the average price per share and the price after the trade, and confirmation sends the previewed amount as `limitAmountCents`; if other trades have moved the price against the member, the trade stops with `PRICE_CHANGED` and needs a new preview. Confirmation is a separate action. Changing inputs clears the preview; a changed published version requires another preview. Released players cannot be bought, but sales remain available when server rules permit them.

Before execution, the browser saves the exact confirmed request and its idempotency key in `sessionStorage`, scoped by user, competition and player. A synchronous lock suppresses duplicate button events. An uncertain network/server response keeps that request and displays Retry same trade. Reloading the player page restores it. Receipt recovery is still available after market closure or suspension. Keep the tab open while an outcome is unconfirmed: closing it discards session storage. If recovery storage cannot be read or written, the form does not send a new trade.

A known business rejection clears the request and requires a fresh preview. Authentication, CSRF, throttling and uncertain server failures keep it. A confirmed receipt clears the request and refreshes balances. A subsequent refresh failure reports that the trade succeeded and that balances need refreshing.

## Rules calculator

The public rules page uses default scoring/pricing settings. The competition rules page uses the current period's immutable settings. Both call `calculateWeeklyPrice` from the same pure engine as settlement. Scenario fields never update competition settings. The calculator has one points field per rating weight (three for the NFL, five for basketball) and accepts any number of consecutive newest-first observations up to that; initialization's no-history median remains an evidence-backed server operation. The reference scenario produces $65.23.

## Basketball competitions

The market response includes `league`, `sport` and `finalWeek`, and the browser takes the competition's wording from its sport definition in `src/shared/sports.ts`. A men's college basketball competition (D33) shows G, F and C positions in the filters and ticker, "tip-off" where the NFL says "kickoff", Yahoo scoring labels and minutes in research, and the rules for its own cutoff and publication. Minutes are shown but not scored. Seasons appear by the years they span, so season 2026 is 2025-26. The competition list names each competition's sport, and the data-status note reads that league's imports.

`tests/e2e/basketball.spec.ts` checks these screens with `participantBrowser(page, { league: 'NCAAM' })`, which serves fictional basketball responses from `tests/helpers/participant-browser.ts`.

## Local operation

The public sample market contains fictional players and cannot execute trades. Participant pages require real authenticated membership and a published competition. Google and Turnstile credentials, the first administrator and hosted resources remain deployment configuration. No authentication bypass or competition seed data is added by step 10.

Browser fixtures intercept responses only in tests. The D1 browser journey routes browser requests through real Hono handlers using an isolated database and test session; it exercises purchase, locked settlement preview, publication, portfolio values and ranking eligibility. Separate browser cases exercise join requests, stale prices, lost responses and receipt recovery, read-only states, failed refreshes, calculator inputs and mobile layout. Database tests verify published research visibility and competition isolation.
