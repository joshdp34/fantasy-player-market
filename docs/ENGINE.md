# Calculation engine

Step 4 puts the calculation code in `src/shared/engine`. It runs in plain TypeScript without React, D1 or Cloudflare. The Worker and a future browser explanation/calculator can import the same functions. `npm test` runs its tests without a database.

## Functions

`src/shared/sports.ts` defines each sport's positions, statistics, scoring values and rating weights. The NFL definition holds the existing values. The NCAAM definition holds D33: positions G, F and C, Yahoo scoring of points, rebounds, assists, steals, blocks and turnovers, and five weights of 5/15 to 1/15. A scoring configuration identifies its sport by its exact set of statistic names; `sportForScoring` returns null for any other set and `validateScoring` rejects it.

`scoreStats` accepts every statistic of the scoring snapshot's sport, using the NFL by default. It returns fantasy points, each field's contribution and a copy of the scoring configuration. Missing, null and nonfinite statistics fail. Football yardage can be negative; every other statistic must be a nonnegative safe integer. Step 5 owns the nflverse field mapping, including fumbles and two-point conversions.

`selectObservations` accepts a per-player schedule, explicit eligible regular seasons and an exclusive `asOf` timestamp. It selects the newest three eligible games by kickoff time. Byes and explicitly evidenced released/no-game records add no observation. Confirmed inactivity and confirmed active-but-unused participation add zero with evidence; participated games use raw scores, including zero or negative scores. Missing evidence, incomplete data, canceled or unfinished past games block calculation. Accepted D08/D09 policies and settlement orchestration are described in docs/SETTLEMENT.md.

Each supplied game must have one selected source revision. Duplicate game IDs fail instead of adding another observation. Games completed at or after the cutoff cannot enter starting history. A source revision must be available before the cutoff and after game completion. The selector rejects a later revision instead of silently substituting an older one. The caller must query the appropriate revision. Results include game/player identity, season, timestamps, revision/import references and participation evidence.

`rateObservations` attaches effective weights to observations already selected newest first. `calculateRating` exposes the same numerical calculation for pricing inputs. Histories shorter than the weight list renormalize the applicable weights; a full history uses the original weights directly. `selectObservations` takes the number of observations to keep, which callers set to the weights' length: three for the NFL and five for NCAAM. An empty history requires an explicit positional fallback with snapshot and position provenance.

`initializeMarket` implements accepted decision D10. The caller supplies the complete eligible pool and each player's position at initialization, and each position must belong to the sport of the scoring snapshot. The function scores each player's available history, calculates each position's median from players with observations, then prices all players. Players without history receive that position's median. A player with a real zero or negative rating remains in the cohort. An empty cohort for any represented position blocks the entire initialization. Even cohorts use the mean of the two central ratings.

The returned initialization snapshot is recursively frozen and contains the pool, positions, configuration, contributing ratings, exact observation references and initial prices. It copies caller data and does not freeze caller objects. The caller supplies a persistent snapshot ID; retries with identical inputs produce identical output. Later additions and position changes follow D21: `medianEntryPrice` returns a new player's entry price as the median of a supplied same-position cohort of integer-cent prices. An even cohort uses the mean of the two central prices, computed in cents and rounded with Math.round. An empty cohort fails.

`calculateInitialPrice` calculates the target from a rating and clamps it to the absolute dollar bounds before rounding to cents. Initialization has no weekly limit or demand adjustment. `calculateWeeklyPrice` returns the target, fundamental price, opening ownership, demand denominator, bounded demand, unrestricted price, integer-cent limits, executable price and percentage change. It also reports which effective restrictions changed the rounded result. Both return the formula version and a copied pricing configuration. A third argument selects `fpm-v2` (D32): the result adds `closingPriceCents`, uses it in place of the previous price in F and applies no demand step. `livePriceCents` returns the live price for an opening price, net shares and opening ownership, within the week's cent limits. `liveTradeAmount` adds the live price of each share in a trade and returns the total with the price before and after it.

## Numerical contract

The reference formula is `fpm-v1`. Fantasy points and intermediate dollar prices retain JavaScript number precision. The weekly result follows the reference's inward cent bounds with its `1e-8` boundary adjustment, then clamps the final `Math.round` result. Do not round the target or fundamental price before demand. Tests compare integer cents exactly and fractional reference results within `1e-10`.

The engine validates finite numbers, safe integer share counts and previous cents, one to ten nonnegative weights totaling one within `1e-10`, and a positive newest weight for short histories. Liquidity must be positive. Alpha and lambda must be in `[0, 1]`; weekly change must be in `[0, 1)`. Absolute bounds must be positive, cent-expressible and ordered; base and performance multiplier must be nonnegative. Overflowing results fail. These are calculation guards; D15 still governs the future administrator editor.

## Caller responsibilities

The engine cannot detect a game omitted entirely from its input. The importer and settlement service must supply a complete relevant schedule, prove participation status and data completeness, and select source revisions from a complete import. Never interpret an absent stats row as zero or pass an incomplete history as a rookie's empty history.

Choose history seasons explicitly. Preseason initialization uses the previous regular season. A caller can include multiple eligible seasons when the rule calls for continuing history across a season boundary. The engine filters preseason/postseason records and never obtains a date or season from the system clock. Use normalized UTC timestamps where possible.

An initialization snapshot must be stored with its competition and immutable settings version. Weekly settlement must store selected observations and effective weights with its pricing explanation, and reuse the frozen initial median for a still-empty history. The numerical pricing helper accepts a fallback value; it cannot authenticate the referenced snapshot. Read that value from the competition's stored initialization snapshot.

The Worker must obtain demand from successful, deduplicated trades and opening ownership from the period snapshot. Current-period aggregate demand must remain private. Publishing, authorization and retry handling belong to later services. Calling a pure pricing function twice is safe, but publishing its output twice must be prevented by the settlement workflow.

## Tests

The suite checks the supplied $60.00 to $65.23 example, scoring components, incomplete records, short histories, inactive games, byes, source cutoffs and corrections. Initialization tests check same-position cohorts, rookie exclusion, empty cohorts, frozen provenance and repeatability. Sport tests cover basketball scoring, five-game ratings, renormalization, sport identification and G/F/C initialization. Price tests cover zero ownership, both demand caps, negative targets, rounding at half cents, absolute bounds and inward weekly bounds.

The invariant test checks upward, downward and moderate scenarios at every starting cent from $5.00 through $200.00 under a $200 maximum, for 58,503 price calculations. `maxPrice: null` means no maximum (D34), which is the default; `storedUpperLimitCents` gives the integer stored with an initial or entry price, the largest safe integer when there is no maximum. Expected limits use integer percentage arithmetic independent of the implementation's floating-point boundary adjustment.
