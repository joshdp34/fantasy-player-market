# Simulated users

D29 adds 100 simulated users to the local 2026 NFL competition, so its rankings have a field to compare against. They live in the development database next to real accounts. `users.is_sim = 1` marks them (migration 0015); they have provider `sim` and an `@sim.invalid` email, so they cannot sign in.

## Seeding

Stop the development server, then run:

```
node scripts/run-ts.mjs scripts/seed-simulation.ts --competition <id>
```

The script refuses to run when simulated users already exist. It opens the draft competition at the current week through the real initialization (D27), so the market starts locked, and then adds the users. Pass `--users` for fewer users and `--seed` to reproduce a run (default 2026). `scripts/run-ts.mjs` bundles the TypeScript script with esbuild and runs it with Node.

Each user joins and buys between the Tuesday after the previous week's cutoff and an hour before the current week's cutoff. Their memberships are dated before the week's market period opens, so the week's weekly ranking and the overall ranking include them. The week is already locked when the script runs, so the script checks each purchase with the normal trade rules as of its date and writes the trade, holding and cash ledger rows directly, with those dates.

## Purchase strategies

Simulated user k (0 to 99) spends (100 − k)% of their starting cash on the best-value players, then spends the rest on randomly chosen players. User 0 buys only best value; user 99 spends 1% on best value and 99% at random. Users take their turns in random order.

Best value is the opening performance rating per dollar of price, so it uses only information available before the week. Best-value buying takes players in that order and buys as many shares as the 50-share limit, the 20% concentration limit and the remaining budget allow. Random buying repeatedly picks a player who can still be bought and a random affordable quantity, until no purchase is possible.

Opening prices are close to a linear function of the rating, so rating per dollar varies little between players. In practice best value favors the highest-rated players.
