# Competition administration

Administrators create competitions and change their settings on the account page. After choosing a competition there, links open three administration pages: Membership administration (/admin/:competitionId/members: enrollment and member status), Market administration (/admin/:competitionId/market: pool, initialization, settlement and player additions) and Member portfolios (/admin/:competitionId/portfolios). Every route described here is under `/api/admin/competitions`, checks the server-side administrator role, and requires the session CSRF token for changes. Each change writes an audit entry. Market initialization, settlement, season opening and player additions are in docs/SETTLEMENT.md.

## Creating a competition

The New competition form creates a draft competition for one league and season (D27, D33). A league has one competition per season; a second request for the same league and season fails with `COMPETITION_EXISTS`. POST `/api/admin/competitions` accepts `name` (3 to 80 characters), `description`, `league` (`NFL`, the default, or `NCAAM`), `season`, `startsAt` in UTC milliseconds, `percentileBp` and `minimumPopulation`. The form has a League field and sends the current time as `startsAt`. The response is `201` with the new ID, `nfl-<season>-<8 hex characters>` or `ncaam-<season>-<8 hex characters>`.

An NFL competition completes after its week-18 settlement. An NCAAM season is numbered by the year it ends, as hoopR numbers it (2026 is 2025-26). Creating one needs that season's stored schedule, and its `final_week` is the last week with a regular-season game; without the schedule the request fails with `SCHEDULE_REQUIRED`.

One guarded transaction inserts the competition with the open-ended `ends_at`, settings version 1 and a `COMPETITION_CREATED` audit entry. Enrollment starts closed. Pricing and trading limits take the published defaults, and scoring and rating weights come from the league's row in `leagues`; the request rejects any other field. The fallback starting cash is the $10,000 default.

## Settings

GET `/:competitionId/settings` returns the competition, its active settings version, the current starting-cash quote from `starting_cash_quotes`, and every settings version, newest first.

The user limited administrator settings to D18 starting cash on November 26, 2026; D05 and D15 remain proposals. POST `/:competitionId/settings` accepts `expectedVersion`, `percentileBp` (1 to 10,000), `minimumPopulation` and a `reason`. It creates the next version, copies every other value from the active version, makes the new version active and records the previous and new values in a `SETTINGS_CHANGED` audit entry. A request is rejected with `SETTINGS_CHANGED` when the active version is no longer `expectedVersion`, and with `SETTINGS_UNCHANGED` when the values match.

New memberships are quoted from the new version at once. Existing members keep their starting cash. Market periods keep the settings version they froze, so a change never reprices an open or settled period. Opening the next season uses the active version, whose pricing values are unchanged. Changing settings on a draft invalidates an existing initialization preview; prepare a new one.

The settings screen accepts the percentile as a percent with up to two decimals (12.5 is 1,250 basis points) and shows the pricing and trading limits read-only. A version with no maximum price (D34) says so.

## Draft player pool

Initialization freezes the pool (D10), so it can change only while the competition is a draft and not initialized. POST `/:competitionId/pool/add` and `/pool/remove` accept up to 250 `playerIds`. Additions must all be imported, unreleased players in the competition's league at one of its positions (QB, RB, WR or TE for the NFL; G, F or C for NCAAM), or the whole request fails with `PLAYER_INELIGIBLE`. Players already in the pool are skipped. Each change writes a `POOL_PLAYERS_ADDED` or `POOL_PLAYERS_REMOVED` audit entry and returns the pool size.

An import can release a player after they join the pool, for example a D26 no-game record for a player on no roster this season. Nobody can buy a released player, so POST `/pool/remove-released` removes every released player from a draft pool in one guarded transaction and writes a `POOL_PLAYERS_REMOVED` audit entry listing them. The Player pool screen shows the count by position and a button for it.

GET `/pool/eligible` lists the players a fill would add, and POST `/pool/fill` adds them all in one guarded transaction. For the NFL (D23) these are players recorded as playing in the previous regular season, and the fill needs all 18 of its weeks imported. For NCAAM (D33 item 5) they are players with at least five regular-season games played this season and an average of 15 or more minutes in them. Only the newest import of each week counts. After initialization, GET `/market/proposals` lists players who qualify this season and are outside the pool; each joins through a D21 addition.

The Player pool screen searches imported players with the market player search, which leaves out players already in the pool. Each result can be added, or all results at once (up to 20). After initialization, new players join through D21 player additions.

## Tests

`tests/integration/competitions.test.ts` creates competitions, builds and freezes a pool, versions starting-cash changes and checks administrator access on disposable D1. `tests/e2e/competition-admin.spec.ts` covers the screens with HTTP fixtures.

## Member portfolios

The Member portfolios section lists every member of the selected competition, with simulated users (D29) marked, and shows one member read-only: their portfolio at the active published prices, their orders and up to 200 trades, newest first. GET `/:competitionId/members/:userId/detail` returns the member, the portfolio (or the reason it cannot be valued), the orders and the trades. Only administrators can read it.
