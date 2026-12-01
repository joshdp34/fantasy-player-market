import { test, expect, type Page } from '@playwright/test';

// Fictional administrator fixtures. They never enter development or hosted D1.
async function signInAdmin(page: Page, overview: () => unknown) {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: {
        user: {
          id: 'admin',
          name: 'Admin',
          email: 'admin@example.test',
          username: 'league_admin',
          role: 'admin',
        },
        csrfToken: 'admin-csrf',
        expiresAt: Date.now() + 60000,
      },
    }),
  );
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({ json: { enabled: false, turnstileSiteKey: null } }),
  );
  await page.route('**/api/competitions', (route) =>
    route.fulfill({ json: { memberships: [] } }),
  );
  await page.route('**/api/competitions/open', (route) =>
    route.fulfill({ json: { competitions: [] } }),
  );
  await page.route('**/api/admin/competitions', (route) =>
    route.fulfill({
      json: {
        competitions: [
          { id: 'a', name: 'NFL market', season: 2026, enrollment_enabled: 1 },
        ],
      },
    }),
  );
  await page.route('**/api/admin/competitions/a/members', (route) =>
    route.fulfill({ json: { members: [] } }),
  );
  await page.route('**/api/admin/competitions/a/market/overview', (route) =>
    route.fulfill({ json: overview() }),
  );
  await page.route('**/api/admin/competitions/a/market/players**', (route) =>
    route.fulfill({ json: { additions: [], candidates: [] } }),
  );
  await page.route('**/api/admin/competitions/a/market/proposals', (route) =>
    route.fulfill({ json: { season: 2026, proposals: [] } }),
  );
  await page.route('**/api/admin/competitions/a/pool/eligible', (route) =>
    route.fulfill({
      json: { historySeason: 2025, missingWeeks: [], candidates: [] },
    }),
  );
}
const overview = (initialized: boolean, week: number) => ({
  competition: {
    status: initialized ? 'ACTIVE' : 'DRAFT',
    continuous: true,
    season: 2026,
    initialized,
  },
  period: initialized
    ? { id: 'p', season: 2026, week, status: 'LOCKED', closesAt: 0 }
    : null,
  offseason: false,
  canAddPlayers: initialized,
  nextSeason: null,
});
const cutoff = Date.UTC(2026, 8, 11, 0, 20);
const status = (week: number, published: boolean) => ({
  period: {
    id: published ? 'next' : 'p',
    season: 2026,
    week,
    status: published ? 'OPEN' : 'LOCKED',
    closes_at: cutoff,
  },
  previews: [],
  jobs: [],
});

test('prepares and publishes opening prices with a no-history attestation', async ({
  page,
}) => {
  let published = false;
  await signInAdmin(page, () => overview(published, 1));
  await page.route('**/api/admin/competitions/a/market/status', (route) =>
    route.fulfill({ json: status(1, false) }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/initialization',
    (route) =>
      route.fulfill({
        json: {
          competition: {
            status: 'DRAFT',
            season: 2026,
            startsAt: 0,
            endsAt: 9007199254740991,
            initialized: false,
          },
          historySeason: 2025,
          pool: [
            {
              playerId: 'qb',
              name: 'Alex Rivers',
              position: 'QB',
              team: 'CHI',
            },
            { playerId: 'te', name: 'Rookie End', position: 'TE', team: 'GB' },
          ],
          imports: Array.from({ length: 18 }, (_, i) => ({
            id: `import-${i + 1}`,
            season: 2025,
            week: i + 1,
            mode: 'AUTOMATIC',
            retrievedAt: Date.UTC(2026, 0, 10),
            rowCount: 2,
          })),
          weeks: [{ week: 1, cutoff }],
          previews: [],
        },
      }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/initialize',
    async (route) => {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      expect(route.request().postDataJSON()).toEqual({
        week: 1,
        historyImportIds: Array.from(
          { length: 18 },
          (_, i) => `import-${i + 1}`,
        ),
        noHistory: [
          {
            playerId: 'te',
            reference: 'https://example.test/roster',
            reason: 'Rookie with no NFL games',
          },
        ],
      });
      await route.fulfill({ json: { id: 'preview-0001', result: {} } });
    },
  );
  await page.route(
    '**/api/admin/competitions/a/market/initialize/preview-0001',
    (route) =>
      route.fulfill({
        json: {
          id: 'preview-0001',
          published,
          otherPublished: false,
          week: 1,
          cutoff,
          expires: cutoff - 3600000,
          noHistory: [],
          positionalMedians: [
            { position: 'QB', performanceRating: 20.3, cohortSize: 1 },
            { position: 'TE', performanceRating: 9.5, cohortSize: 1 },
          ],
          prices: [
            {
              playerId: 'qb',
              name: 'Alex Rivers',
              position: 'QB',
              finalPriceCents: 7000,
              observations: 3,
            },
            {
              playerId: 'te',
              name: 'Rookie End',
              position: 'TE',
              finalPriceCents: 3900,
              observations: 0,
            },
          ],
        },
      }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/initialize/preview-0001/publish',
    async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        reason: 'Opening prices reviewed',
      });
      published = true;
      await route.fulfill({
        json: { id: 'preview-0001', status: 'PUBLISHED' },
      });
    },
  );
  await page.goto('/admin/a/market');
  const panel = page.getByRole('region', { name: 'Market initialization' });
  await expect(panel.getByText('18 of 18 weeks imported.')).toBeVisible();
  await expect(panel.getByText('1 QB / 0 RB / 0 WR / 1 TE')).toBeVisible();

  await panel.getByLabel('Player', { exact: true }).selectOption('te');
  await panel.getByLabel('Source URL').fill('https://example.test/roster');
  await panel
    .getByLabel('Reason', { exact: true })
    .fill('Rookie with no NFL games');
  await panel.getByRole('button', { name: 'Add attestation' }).click();
  await expect(
    panel.getByText('Rookie End / Rookie with no NFL games'),
  ).toBeVisible();

  await panel.getByRole('button', { name: 'Prepare opening prices' }).click();
  const preview = panel.getByLabel('Initialization preview');
  await expect(
    preview.getByRole('row', {
      name: /Rookie End TE \$39\.00 Position median/,
    }),
  ).toBeVisible();
  await expect(
    preview.getByRole('row', { name: /Alex Rivers QB \$70\.00 3 games/ }),
  ).toBeVisible();

  const publish = preview.getByRole('button', {
    name: 'Publish opening prices',
  });
  await expect(publish).toBeDisabled();
  await preview
    .getByLabel('Reason for publication')
    .fill('Opening prices reviewed');
  await publish.click();
  expect(published).toBe(false);
  await preview.getByRole('button', { name: 'Confirm opening week 1' }).click();
  // Once initialized, the settlement panel replaces initialization.
  await expect(
    page.getByRole('region', { name: 'Weekly settlement' }),
  ).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Market initialization' }),
  ).toHaveCount(0);
});

const review = (
  state: 'PREPARING' | 'READY' | 'PUBLISHED',
  notBefore: number,
) => ({
  id: 'run-0001-abcdef',
  status: state,
  progress: { stage: state === 'PREPARING' ? 'PRICES' : 'READY', offset: 0 },
  result: {
    prices: [
      {
        playerId: 'qb',
        previousPriceCents: 7000,
        finalPriceCents: 7350,
        percentageChange: 5,
        observations: [{}],
      },
      {
        playerId: 'rookie',
        kind: 'MEDIAN_ENTRY',
        position: 'QB',
        finalPriceCents: 7000,
        observations: [],
      },
    ],
    portfolios: [
      { userId: 'alice', totalCents: 1003500, rank: 1 },
      { userId: 'bob', totalCents: 1000000, rank: 2 },
    ],
    notBefore,
    next: { week: 4, cutoff },
    additions: ['rookie'],
    positionChanges: [],
  },
  players: { qb: 'Alex Rivers', rookie: 'Rookie Passer' },
  usernames: { alice: 'alice_fpm', bob: null },
});

test('prepares a locked week in chunks and publishes after confirmation', async ({
  page,
}) => {
  let prepareCalls = 0;
  let published = false;
  await signInAdmin(page, () => overview(true, 3));
  await page.route('**/api/admin/competitions/a/market/status', (route) =>
    route.fulfill({ json: status(published ? 4 : 3, published) }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/prepare',
    async (route) => {
      expect(route.request().postDataJSON()).toEqual({ periodId: 'p' });
      prepareCalls++;
      await route.fulfill({
        json: review(prepareCalls < 3 ? 'PREPARING' : 'READY', 0),
      });
    },
  );
  await page.route(
    '**/api/admin/competitions/a/market/previews/run-0001-abcdef',
    (route) =>
      route.fulfill({ json: review(published ? 'PUBLISHED' : 'READY', 0) }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/previews/run-0001-abcdef/publish',
    async (route) => {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      expect(route.request().postDataJSON()).toEqual({
        reason: 'Week 3 reviewed',
      });
      published = true;
      await route.fulfill({
        json: { runId: 'run-0001-abcdef', status: 'PUBLISHED' },
      });
    },
  );
  await page.goto('/admin/a/market');
  const panel = page.getByRole('region', { name: 'Weekly settlement' });
  await expect(
    panel.getByText(/Current market: 2026 week 3 \/ locked/),
  ).toBeVisible();
  await panel
    .getByRole('button', { name: 'Prepare week 3 settlement' })
    .click();
  const preview = panel.getByLabel('Settlement preview');
  await expect(preview.getByText('Preview run-0001 / ready')).toBeVisible();
  expect(prepareCalls).toBe(3);
  await expect(
    preview.getByRole('row', {
      name: /Alex Rivers \$70\.00 \$73\.50 \+5\.00%/,
    }),
  ).toBeVisible();
  await expect(
    preview.getByRole('row', { name: /Rookie Passer New \$70\.00 QB median/ }),
  ).toBeVisible();
  await expect(
    preview.getByText('Entering at their position median: Rookie Passer.'),
  ).toBeVisible();
  await expect(
    preview.getByRole('row', { name: '2 Unnamed member $10,000.00' }),
  ).toBeVisible();

  await preview.getByLabel('Reason for publication').fill('Week 3 reviewed');
  await preview.getByRole('button', { name: 'Publish settlement' }).click();
  expect(published).toBe(false);
  await preview.getByRole('button', { name: 'Confirm publication' }).click();
  await expect(
    panel.getByText('Prices are published. Week 4 is the current market.'),
  ).toBeVisible();
  await expect(preview.getByText('This preview is published.')).toBeVisible();
  await expect(
    panel.getByText(/Current market: 2026 week 4 \/ open/),
  ).toBeVisible();
});

test('keeps publication closed before the Tuesday opening', async ({
  page,
}) => {
  await signInAdmin(page, () => overview(true, 3));
  await page.route('**/api/admin/competitions/a/market/status', (route) =>
    route.fulfill({
      json: {
        ...status(3, false),
        previews: [
          {
            id: 'run-0001-abcdef',
            market_period_id: 'p',
            status: 'READY',
            published_at: null,
          },
        ],
      },
    }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/previews/run-0001-abcdef',
    (route) => route.fulfill({ json: review('READY', Date.now() + 86400000) }),
  );
  await page.goto('/admin/a/market');
  const panel = page.getByRole('region', { name: 'Weekly settlement' });
  await panel.getByRole('button', { name: 'Review preview run-0001' }).click();
  const preview = panel.getByLabel('Settlement preview');
  await expect(preview.getByText(/Publication is not open yet/)).toBeVisible();
  await preview.getByLabel('Reason for publication').fill('Too early');
  await expect(
    preview.getByRole('button', { name: 'Publish settlement' }),
  ).toBeDisabled();
});
