# Simulated users

D29 adds 100 simulated users to the local 2026 NFL competition, so its rankings have a field to compare against. The same users also play the 2026-27 men's college basketball competition on the hosted site. They live in the development database next to real accounts. `users.is_sim = 1` marks them (migration 0015); they have provider `sim` and an `@sim.invalid` email, so they cannot sign in.

## Seeding

Stop the development server, then run:

```
node scripts/run-ts.mjs scripts/seed-simulation.ts --competition <id>
```

The script refuses to run when simulated users already exist. It opens the draft competition at the current week through the real initialization (D27), so the market starts locked, and then adds the users. Pass `--users` for fewer users and `--seed` to reproduce a run (default 2026). `scripts/run-ts.mjs` bundles the TypeScript script with esbuild and runs it with Node.

Each user joins and buys between the Tuesday after the previous week's cutoff and an hour before the current week's cutoff. Their memberships are dated before the week's market period opens, so the week's weekly ranking and the overall ranking include them. The week is already locked when the script runs, so the script checks each purchase with the normal trade rules as of its date and writes the trade, holding and cash ledger rows directly, with those dates.

## Joining another competition

The seed script creates the users once. To add them to another active competition, such as a basketball season:

```
node scripts/run-ts.mjs scripts/simulate-trades.ts --join --competition <id>
```

Each simulated user who is not a member joins through the normal starting-cash quote (D18) with a `MEMBERSHIP_JOINED` audit entry, dated now. They are then treated like any late member: the overall ranking includes them from admission, and weekly rankings once they have a complete week. The same run then trades or places orders for them. `--join` does not work with `--dry-run`.

The basketball users joined on December 9, 2026, while week 7 was locked, so their first purchases are orders that fill when week 8 opens.

## Purchase strategies

Simulated user k (0 to 99) spends (100 − k)% of their starting cash on the best-value players, then spends the rest on randomly chosen players. User 0 buys only best value; user 99 spends 1% on best value and 99% at random. Users take their turns in random order.

Best value is the opening performance rating per dollar of price, so it uses only information available before the week. Best-value buying takes players in that order and buys as many shares as the 50-share limit, the 20% concentration limit and the remaining budget allow. Random buying repeatedly picks a player who can still be bought and a random affordable quantity, until no purchase is possible.

Opening prices are close to a linear function of the rating, so rating per dollar varies little between players. In practice best value favors the highest-rated players.

## Weekly trades on the hosted site

Double-click "Simulated trades.cmd" in the project folder (D31). It runs each active competition with simulated users in turn, NFL first, and a problem in one does not stop the other; `--competition <id>` limits it to one. It connects to the production database through this computer's Wrangler sign-in, so run `npx wrangler login` first if the sign-in has expired. It needs no token and adds no web endpoint.

- Market open: trades execute immediately. Under `fpm-v2` (D32) each trade moves the price like a member's trade, so users who trade later in a run pay the moved prices. Targets are planned from the opening prices; a purchase the moved price makes unaffordable is reduced.
- Week locked: it places orders that fill after the settlement is published, starting from the next week's opening prices. Each user's sales are placed before their purchases.
- Market paused, or schedule expired: it stops and says why.

Every open-market trade uses the normal rule evaluation and the same atomic snapshot check as a member's trade, and the same batch verifies `users.is_sim`. Random choices are seeded by the week, the mode and the round, so running it again in the same week only finishes an interrupted run. To make an additional round, or to see the plan without changing anything:

```
"Simulated trades.cmd" --round 2
"Simulated trades.cmd" --dry-run
```

Once a week opens, the script waits for earlier simulated orders to finish filling before it trades again.
