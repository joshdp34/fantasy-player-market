# Weekly update

Each week the hosted market needs that week's statistics before it can settle. The GitHub R data workflow is disabled, so an administrator uploads them from this computer. Game schedules refresh on their own through the Cloudflare market job.

## Upload the statistics

Double-click `Weekly update.cmd` once the week's games are over:

- NFL: after the week locks and nflverse has published its games, usually Tuesday morning.
- Men's college basketball: after Sunday's last game is final, usually by 12:30 a.m. Central on Monday. The script reads that week's box scores directly from ESPN.

It runs `scripts/weekly-update.ps1`, which:

1. Reads the hosted database through this computer's Wrangler sign-in and finds each active competition whose week has passed its cutoff and is not settled.
2. For each league with such a week, builds the import into a new folder: `npm run import:nfl` into `artifacts/week-<n>-<time>`, or `npm run import:ncaam` into `artifacts/hoopr-<season>-<week>-<time>`.
3. Stops that league without uploading if any player is still unsettled, any regular-season game is not final, or any player in the market is missing from the data. A basketball game that was postponed or canceled does not count, and tournament games never do.
4. Uploads each checked import with the automatic import credential (`IMPORT_TOKEN`), then lists the steps left on the site.

When both leagues have a locked week, it handles both, and a problem with one does not stop the other. `Weekly update.cmd -League NCAAM` or `-League NFL` limits it to one league.

The first run asks for the token and offers to save it in `%LOCALAPPDATA%\FPM\import-token.xml`, encrypted with Windows DPAPI for the current Windows account. It is never written to the repository. `Weekly update.cmd -ForgetToken` deletes it, and `Weekly update.cmd -DryRun` does everything except the upload.

Running it again for the same data uploads the same import ID, so a repeated or interrupted run is safe. If a week's games are not all final yet, the script says so; try again later. Basketball weeks lock on Monday and stay locked until their games end on Sunday, so a run during the week stops at this check. Weeks that need manual review still follow docs/IMPORTING.md.

## Finish on the site

1. Open the competition's market administration page (`/admin/<competition>/market`) and prepare the weekly preview under Weekly settlement.
2. Check that no price moves more than 15%, the top ten standings look right, and no price looks wrong.
3. Publish with a reason and two confirmations. Publication is final. NFL publication is allowed from Tuesday, Chicago time; basketball publication is allowed as soon as the import is complete. The next week then opens and queued orders fill.
4. Optionally double-click `Simulated trades.cmd` so the simulated users rebalance in each competition; see docs/SIMULATION.md.
