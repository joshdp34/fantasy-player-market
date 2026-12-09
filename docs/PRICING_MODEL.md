# Pricing model

Status: specification extracted from Initial_plan.txt, November 24, 2026. Formula identifier: fpm-v1. This identifier names the original equations; it does not approve unresolved policies in DECISIONS.md.

## Units and inputs

Store cash, executed share prices and holding cost basis as integer cents. In the pricing model, P, T and F are dollar amounts; convert previousPriceCents to dollars by dividing by 100. Quantities and demand inputs are nonnegative integers. Fantasy points and intermediate prices can be fractional or negative. Only the final executable price is restricted: at least $5, with no maximum under accepted D34 (the original rules capped it at $200).

Order fantasy-point observations newest first. Every observation records its player, game, participation evidence and source revision. Select them using GAME_RULES.md before calling the pure pricing function. Confirmed inactivity and confirmed active-but-unused participation receive zero under accepted D09. Missing observations never become zeros.

## Default parameters

| Parameter | Meaning | Default |
| --- | --- | --- |
| weights | Newest through oldest performance weights | [0.50, 0.30, 0.20] |
| basePrice | Base target in dollars | 10 |
| performanceMultiplier | Dollars per fantasy-point rating | 3 |
| alpha | Fraction moving toward performance target | 0.25 |
| lambda | Demand sensitivity | 0.20 |
| liquidityFloor | Minimum demand denominator in shares | 200 |
| maxWeeklyChange | Fractional weekly price bound | 0.15 |
| minPrice | Absolute dollar floor | 5 |
| maxPrice | Absolute dollar ceiling, or none | None (D34); 200 in the original rules |

All numeric inputs must be finite. Weights must be nonnegative, have a positive applicable sum, and sum to one within a documented numerical tolerance. The liquidity floor must be positive. Require a positive minimum price and a maximum at least as large. The allowed administrator ranges for nondefault parameters are D15; do not enable arbitrary settings before validating them. The previous executable price must already be valid under the period's applicable bounds.

## Fantasy scoring

Calculate points from raw statistics under the competition's scoring snapshot. Do not import a provider's precomputed fantasy score as the authoritative FPM score.

| Statistic | Points per unit |
| --- | --- |
| Passing yard | 0.04 |
| Passing touchdown | 4 |
| Interception thrown | -2 |
| Rushing yard | 0.10 |
| Rushing touchdown | 6 |
| Reception | 0.50 |
| Receiving yard | 0.10 |
| Receiving touchdown | 6 |
| Fumble lost | -2 |
| Successful two-point conversion | 2 |

FP = 0.04 * PassYds + 4 * PassTD - 2 * INT + 0.10 * RushYds + 6 * RushTD + 0.50 * Rec + 0.10 * RecYds + 6 * RecTD - 2 * FumLost + 2 * TwoPt.

The importer must map all credited passing, rushing and receiving two-point conversions, and all applicable lost-fumble categories, without double counting. Confirm field semantics from actual source data in step 5. Negative yards are legitimate. Missing fields and missing rows require validation; a provider null must not silently become a scoring zero. Unlisted bonuses, return scores and defensive scoring are not enabled by this formula.

Men's college basketball (D33) uses the Yahoo formula:

| Statistic | Points per unit |
| --- | --- |
| Point | 1 |
| Rebound | 1.2 |
| Assist | 1.5 |
| Steal | 3 |
| Block | 3 |
| Turnover | -1 |

FP = Pts + 1.2 * Reb + 1.5 * Ast + 3 * Stl + 3 * Blk - TO. There are no shooting, three-point or double-double terms. Minutes decide participation and pool eligibility but score nothing.

## Recent rating

For three observations, R = 0.50 * FP_newest + 0.30 * FP_second + 0.20 * FP_third.

For two observations, renormalize the first two weights: R = (0.50 * FP_newest + 0.30 * FP_second) / 0.80. For one observation, R is that observation's points. For zero observations, use the player's positional median rating.

Do not append fabricated zero games to complete the list. Rookies with no eligible history receive the positional median starting valuation. D10 was accepted November 25, 2026: use the ratings of eligible same-position players with at least one observation, excluding zero-history players from the reference cohort. Average the two central ratings for even cohorts. Freeze the eligible pool and positions at initialization; an empty positional cohort blocks initialization for review. Median fallback is not evidence that a player participated in a game.

D33 gives men's college basketball five weights, 5/15, 4/15, 3/15, 2/15 and 1/15, renormalized the same way for shorter histories.

The reference pricing function assumes three observations; the engine takes the window length from the weights. Implement history selection and fallback outside that function, then share the rating calculation with initialization and weekly settlement.

## Initial prices

P0 = max(5, 10 + 3 * R0). With a maximum M, P0 = clip(10 + 3 * R0, 5, M), where clip(x, a, b) = min(b, max(a, x)); the original rules used M = 200.

Use the most recent eligible regular-season history available before competition start. If the competition starts before the season, use the previous regular season. Round the final bounded price to cents. The 15% weekly bound does not apply to initialization, because no preceding competition price exists.

There is no opening demand adjustment. Each competition receives its own initial prices. Initial history must not include games completed after its start.

## Weekly price calculation

1. Calculate R from the selected history.
2. Performance target: T = b + c * R = 10 + 3 * R.
3. Smoothed fundamental: F = (1 - alpha) * P + alpha * T = 0.75 * P + 0.25 * T.
4. Demand: D = clip((B - S) / max(O, L), -1, 1).
5. Unrestricted price: P_star = F * (1 + lambda * D).
6. Apply weekly and absolute price restrictions, then express the executable result in cents using the reference rounding procedure below.

B is shares successfully bought during the closed period; S is shares successfully sold during it. O is total shares held at the start of that period, across its competition's participants. These are share counts, not numbers of trades or dollar volume. Do not use closing ownership as O. Failed trades and repeated requests do not contribute demand.

The original unguarded division by O is superseded by the bounded, liquidity-floor equation and reference implementation in Initial_plan.txt. Use the latter.

With defaults, the combined unrestricted equation is P_star = [0.75 * P + 0.25 * (10 + 3 * R)] * (1 + 0.20 * D).

In dollar notation, bounds are max(5, 0.85 * P) and 1.15 * P, or min(M, 1.15 * P) with a maximum M. Do not clamp T or F independently, and do not round them before computing P_star.

## Live prices (fpm-v2)

Accepted D32 adds formula `fpm-v2`. During an open week, a player's live price is clip(round(P_open * (1 + lambda * D) * 100), lowerLimitCents, upperLimitCents) in cents, where P_open is the week's published opening price in dollars, D uses the week's net shares so far (bought minus sold) with the same max(O, L) denominator, and the limits are the executable cent bounds below, calculated from P_open. A purchase of q shares at net demand n pays the sum of the live prices at n, n + 1, ..., n + q - 1. A sale of q shares receives the sum at n - 1, ..., n - q. Each term is an integer number of cents.

Settlement under `fpm-v2` sets P_close to the live price at the week's final net demand, then F = (1 - alpha) * P_close + alpha * T and P_star = F, with no second demand step. The cent bounds still use the opening price as previousPriceCents. With the reference inputs, P_close is $62.40 and the result is 6452 cents: F is 64.525 in exact arithmetic, but the floating-point value is just below the half cent, so `Math.round` gives 6452.

`fpm-v1` weeks are unchanged. A settlement uses the formula of the settings version its period opened with.

## Executable rounding

Follow the supplied TypeScript reference's cent-bound procedure exactly:

- lowerLimitCents = max(round(minPrice * 100), ceil(previousPriceCents * (1 - maxWeeklyChange) - 1e-8)).
- upperLimitCents = floor(previousPriceCents * (1 + maxWeeklyChange) + 1e-8), and no more than round(maxPrice * 100) when there is a maximum.
- finalPriceCents = clip(round(P_star * 100), lowerLimitCents, upperLimitCents).
- percentageChange = 100 * (finalPriceCents - previousPriceCents) / previousPriceCents.

Here round means JavaScript Math.round, as in the reference implementation. The epsilon is the reference's floating-point boundary adjustment, not an additional allowed price movement. Enforce the integer-cent bounds after rounding, so the executable price cannot exceed a weekly bound by a fraction of a cent. Fail invalid configurations with reversed bounds.

R uses a different tie-breaking rule in its default round() function. R prepares source statistics; the TypeScript pricing engine owns executable-price rounding. Any R analysis that compares FPM prices must reproduce the stated rounding rule explicitly.

## Reference example

Inputs: previousPriceCents = 6000; fantasy points = [25, 18, 12]; B = 150; S = 50; O = 500; default configuration.

| Calculation | Expected result |
| --- | --- |
| R | 20.3 |
| T | $70.90 |
| F, before display formatting | $62.725 |
| D | 0.20 |
| lambda * D | 0.04 |
| P_star | $65.234 |
| lowerLimitCents | 5100 |
| upperLimitCents | 6900 |
| finalPriceCents | 6523 |
| percentageChange | 8.716666666666667% |

The displayed new price is $65.23 and its percentage change is +8.72%. The illustrative simulator's $62.72 fundamental display must not replace the unrounded $62.725 calculation input. The machine-readable fixture is tests/fixtures/pricing-reference.json.

## Basketball reference example

tests/fixtures/basketball-reference.json checks the D33 rules against the engine.

A line of 20 points, 8 rebounds, 5 assists, 2 steals, 1 block and 3 turnovers scores 20 + 9.6 + 7.5 + 6 + 3 - 3 = 43.1 fantasy points.

With five observations of [30, 22, 18, 25, 15], newest first, R = (5 * 30 + 4 * 22 + 3 * 18 + 2 * 25 + 1 * 15) / 15 = 23.8. With only the newest three, the weights become 5/12, 4/12 and 3/12, and R = (150 + 88 + 54) / 12 = 24.333...

Under `fpm-v2`, from an opening price of $60.00 with no net demand, the five-game rating gives T = $81.40, F = 0.75 * 60 + 0.25 * 81.40 = $65.35, and a new price of 6535 cents, inside the 5100 to 6900 cent bounds.

## Explanation records

For each staged and published result, store the competition, period, player, formula version, immutable configuration and source-observation references. Store previous price, observations, effective weights, R, T, F, opening ownership, B, S, D, demand adjustment, unrestricted price, both cent bounds, executable price and percentage change. Record fallback provenance when fewer than three observations exist.

Intermediate targets may require fractions of a cent; store sufficient precision and name units explicitly. A rounded display target must not later become a calculation input. Record whether an absolute or weekly bound affected the result.

## Implementation and test coverage

Step 4 implements these calculations in src/shared/engine with no database or Cloudflare imports. Tests consume the canonical fixture and cover limited history, positional initialization, negative scores, confirmed inactivity, byes, missing data, demand saturation, zero ownership, price floors/ceilings and cent-bound edges. The default price-limit test checks every starting cent from 500 through 20000 under downward, upward and moderate price scenarios. See docs/ENGINE.md for the function contracts and caller responsibilities.

Step 8 settlement tests must prove that repeated processing uses the same frozen inputs and never compounds a published update. The pure engine calculates a result; it does not publish prices or enforce settlement idempotency in storage.
