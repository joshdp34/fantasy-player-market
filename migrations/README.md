# Database migrations

The numbered SQL files create the competition schema and its integrity triggers. Apply them with `npm run db:migrate`. Check for pending files with `npm run db:migrations`; rerunning the apply command skips recorded migrations.

Run `npm run db:check` to check the local binding and `npm run test:db` for disposable D1 integration tests. Local data lives in the ignored `.wrangler` directory. Staging and production use separate databases that will be provisioned during deployment work.

Do not edit an already-applied migration or delete development state to rerun it. Add the next numbered migration. The schema, funding triggers and repository access boundary are documented in docs/DATABASE.md.
