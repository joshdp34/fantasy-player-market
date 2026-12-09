import { test, expect } from '@playwright/test';

// Fictional administrator fixtures. They never enter development or hosted D1.
test('creates a draft competition, changes starting cash and builds the pool', async ({
  page,
}) => {
  const id = 'nfl-2026-abcd1234';
  let created = false;
  let version = 1;
  const pool: Record<string, unknown>[] = [];
  const candidates = [
    { playerId: 'qb', name: 'Alex Rivers', position: 'QB', team: 'CHI' },
    { playerId: 'wr', name: 'Sam Fields', position: 'WR', team: 'GB' },
  ];
  const settingsVersion = (v: number) => ({
    version: v,
    createdAt: 0,
    fallbackCents: 1000000,
    percentileBp: v === 1 ? 2500 : 1250,
    minimumPopulation: v === 1 ? 50 : 20,
    formulaVersion: 'fpm-v1',
    basePriceCents: 1000,
    minimumPriceCents: 500,
    maximumPriceCents: 20000,
    maximumWeeklyChange: 0.15,
    maximumShares: 50,
    maximumConcentration: 0.2,
  });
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
  await page.route('**/api/admin/competitions', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      expect(route.request().postDataJSON()).toMatchObject({
        name: 'NFL market',
        league: 'NFL',
        description: 'One portfolio across seasons',
        season: 2026,
        percentileBp: 2500,
        minimumPopulation: 50,
      });
      created = true;
      return route.fulfill({ status: 201, json: { id, status: 'DRAFT' } });
    }
    return route.fulfill({
      json: {
        competitions: created
          ? [
              {
                id,
                name: 'NFL market',
                season: 2026,
                status: 'DRAFT',
                enrollment_enabled: 0,
              },
            ]
          : [],
      },
    });
  });
  await page.route(`**/api/admin/competitions/${id}/members`, (route) =>
    route.fulfill({ json: { members: [] } }),
  );
  await page.route(
    `**/api/admin/competitions/${id}/settings`,
    async (route) => {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataJSON()).toEqual({
          expectedVersion: 1,
          percentileBp: 1250,
          minimumPopulation: 20,
          reason: 'Smaller opening field',
        });
        version = 2;
        return route.fulfill({ json: { version } });
      }
      return route.fulfill({
        json: {
          competition: {
            name: 'NFL market',
            status: 'DRAFT',
            season: 2026,
            activeVersion: version,
            initialized: false,
            poolSize: pool.length,
            quoteMethod: 'FALLBACK',
            quoteCents: 1000000,
          },
          versions: Array.from({ length: version }, (_, i) =>
            settingsVersion(version - i),
          ),
        },
      });
    },
  );
  await page.route(`**/api/admin/competitions/${id}/market/overview`, (route) =>
    route.fulfill({
      json: {
        competition: {
          status: 'DRAFT',
          continuous: true,
          season: 2026,
          initialized: false,
        },
        period: null,
        offseason: false,
        canAddPlayers: false,
        nextSeason: null,
      },
    }),
  );
  await page.route(
    `**/api/admin/competitions/${id}/market/players**`,
    (route) =>
      route.fulfill({
        json: {
          additions: [],
          candidates: candidates.filter(
            (c) => !pool.some((p) => p.playerId === c.playerId),
          ),
        },
      }),
  );
  await page.route(
    `**/api/admin/competitions/${id}/market/initialization`,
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
          pool,
          imports: [],
          weeks: [],
          previews: [],
        },
      }),
  );
  await page.route(
    `**/api/admin/competitions/${id}/pool/add`,
    async (route) => {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      const { playerIds } = route.request().postDataJSON() as {
        playerIds: string[];
      };
      pool.push(...candidates.filter((c) => playerIds.includes(c.playerId)));
      await route.fulfill({ json: { poolSize: pool.length } });
    },
  );
  // D23: two players outside the pool played in 2025.
  const played = [
    {
      playerId: 'nflverse:wr1',
      name: 'Last Year Receiver',
      position: 'WR',
      team: 'DAL',
      games: 16,
    },
    {
      playerId: 'nflverse:te1',
      name: 'Last Year End',
      position: 'TE',
      team: 'KC',
      games: 9,
    },
  ];
  await page.route(
    `**/api/admin/competitions/${id}/market/proposals`,
    (route) => route.fulfill({ json: { season: 2026, proposals: [] } }),
  );
  await page.route(`**/api/admin/competitions/${id}/pool/eligible`, (route) =>
    route.fulfill({
      json: {
        historySeason: 2025,
        missingWeeks: [],
        candidates: played.filter(
          (c) => !pool.some((p) => p.playerId === c.playerId),
        ),
      },
    }),
  );
  await page.route(
    `**/api/admin/competitions/${id}/pool/fill`,
    async (route) => {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      expect(route.request().postDataJSON()).toEqual({});
      pool.push(...played);
      await route.fulfill({ json: { added: 2, poolSize: pool.length } });
    },
  );
  await page.route(
    `**/api/admin/competitions/${id}/pool/remove`,
    async (route) => {
      const { playerIds } = route.request().postDataJSON() as {
        playerIds: string[];
      };
      expect(playerIds).toHaveLength(1);
      pool.splice(
        pool.findIndex((p) => p.playerId === playerIds[0]),
        1,
      );
      await route.fulfill({ json: { poolSize: pool.length } });
    },
  );

  await page.goto('/account');
  const form = page.getByRole('form', { name: 'New competition' });
  const createButton = form.getByRole('button', {
    name: 'Create draft competition',
  });
  await expect(createButton).toBeDisabled();
  await form.getByLabel('Name').fill('NFL market');
  await form.getByLabel('Description').fill('One portfolio across seasons');
  await form.getByLabel('First NFL season').fill('2026');
  await form.getByLabel('Starting-cash percentile (%)').fill('101');
  await expect(createButton).toBeDisabled();
  await form.getByLabel('Starting-cash percentile (%)').fill('25');
  await createButton.click();

  // The new draft is selected, with its settings and pool.
  await expect(page.getByLabel('Competition', { exact: true })).toHaveValue(id);
  const settings = page.getByRole('region', { name: 'Competition settings' });
  await expect(
    settings.getByText('NFL market / 2026 / draft / settings version 1'),
  ).toBeVisible();
  await expect(
    settings.getByText(
      'A new member joining now would start with $10,000.00 (the $10,000.00 fallback).',
    ),
  ).toBeVisible();
  await expect(
    settings.getByText(/Price range \$5\.00 to \$200\.00/),
  ).toBeVisible();

  const save = settings.getByRole('button', { name: 'Save as version 2' });
  await settings.getByLabel('Starting-cash percentile (%)').fill('12.5');
  await settings
    .getByLabel('Traders needed before the percentile applies')
    .fill('20');
  await expect(save).toBeDisabled();
  await settings.getByLabel('Reason for change').fill('Smaller opening field');
  await save.click();
  await expect(
    settings.getByText(
      'Settings version 2 is active. New members are quoted from it now.',
    ),
  ).toBeVisible();
  await expect(
    settings.getByText('Version 2 (active) / 12.5% after 20 traders'),
  ).toBeVisible();
  await expect(
    settings.getByText('Version 1 / 25% after 50 traders'),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Market administration' }).click();
  const poolPanel = page.getByRole('region', { name: 'Player pool' });
  await expect(
    poolPanel.getByText(
      /2 players outside the pool played at least one 2025 regular-season game \(0 QB, 0 RB, 1 WR, 1 TE\)/,
    ),
  ).toBeVisible();
  await poolPanel.getByRole('button', { name: 'Add 2 players' }).click();
  await expect(
    poolPanel.getByText('Added 2 players. The pool has 2.'),
  ).toBeVisible();
  await expect(
    poolPanel.getByText('Everyone who played in 2025 is in the pool.'),
  ).toBeVisible();
  await poolPanel.getByRole('button', { name: 'Remove Last Year End' }).click();
  await poolPanel
    .getByRole('button', { name: 'Remove Last Year Receiver' })
    .click();
  await expect(poolPanel.getByText('In the pool (0)')).toBeVisible();

  await poolPanel.getByLabel('Search imported players').fill('Ri');
  await poolPanel.getByRole('button', { name: 'Search' }).click();
  await poolPanel.getByRole('button', { name: 'Add all 2 results' }).click();
  await expect(poolPanel.getByText('In the pool (2)')).toBeVisible();
  await poolPanel.getByRole('button', { name: 'Remove Sam Fields' }).click();
  await expect(poolPanel.getByText('In the pool (1)')).toBeVisible();
  // The initialization panel reloads with the changed pool.
  await expect(
    page
      .getByRole('region', { name: 'Market initialization' })
      .getByText('1 QB / 0 RB / 0 WR / 0 TE'),
  ).toBeVisible();
});
