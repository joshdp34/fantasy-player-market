import { test, expect } from '@playwright/test';

test('shows the real unconfigured sign-in state and reloads the account route', async ({
  page,
}) => {
  await page.goto('/account');
  await expect(
    page.getByRole('heading', { name: 'Sign in to get started' }),
  ).toBeVisible();
  await expect(
    page.getByText('Sign-in will be available when account setup is complete.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Continue with Google' }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Join the competition' }),
  ).toBeVisible();
});

test('chooses a username and joins an open competition with CSRF and verification', async ({
  page,
}, testInfo) => {
  let username: string | null = null;
  let joined = false;
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: {
        user: {
          id: 'alice',
          name: 'Alice',
          email: 'alice@example.test',
          username,
          role: 'user',
        },
        csrfToken: 'browser-test-csrf',
        expiresAt: Date.now() + 60000,
      },
    }),
  );
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        provider: 'google',
        turnstileSiteKey: 'browser-test-site',
      },
    }),
  );
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.turnstile = { render(element, options) { element.textContent = 'Verification test fixture'; options.callback('browser-test-token'); return 'test'; }, remove() {} };`,
      }),
  );
  await page.route('**/api/competitions', (route) =>
    route.fulfill({
      json: {
        memberships: [
          {
            id: 'a',
            name: 'Autumn league',
            season: 2026,
            status: 'SUSPENDED',
            cash_balance_cents: 1000000,
            joined_at: 1,
          },
        ],
      },
    }),
  );
  await page.route('**/api/competitions/open', (route) =>
    route.fulfill({
      json: {
        competitions: [
          {
            id: 'b',
            name: 'Friends league',
            league: 'NFL',
            season: 2026,
            starting_cash_cents: 812345,
            member_status: joined ? 'ACTIVE' : null,
          },
        ],
      },
    }),
  );
  await page.route('**/api/competitions/a/my-portfolio', (route) =>
    route.fulfill({ json: { holdings: [] } }),
  );
  await page.route('**/api/auth/username', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe('browser-test-csrf');
    expect(route.request().postDataJSON()).toEqual({ username: 'gridiron_al' });
    username = 'gridiron_al';
    await route.fulfill({ json: { username } });
  });
  await page.route('**/api/competitions/join', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe('browser-test-csrf');
    expect(route.request().postDataJSON()).toEqual({
      competitionId: 'b',
      turnstileToken: 'browser-test-token',
    });
    joined = true;
    await route.fulfill({
      json: { status: 'ACTIVE', startingCashCents: 812345 },
    });
  });
  await page.goto('/account');
  await expect(
    page.getByText('You can view your portfolio. Trading is suspended.'),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Membership administration' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'View holdings' }).click();
  await expect(page.getByText('No shares held.')).toBeVisible();
  await expect(
    page.getByText('Choose a username before joining a competition.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Join Friends league' }),
  ).toBeDisabled();
  await page.getByLabel('Username').fill('9bad');
  await expect(
    page.getByRole('button', { name: 'Save username' }),
  ).toBeDisabled();
  await page.getByLabel('Username').fill('gridiron_al');
  await page.getByRole('button', { name: 'Save username' }).click();
  // D30: the first username completes registration, which joins the active
  // competitions, and the new member goes to their competitions.
  await expect(page).toHaveURL(/\/competitions$/);
  await page.goto('/account');
  await expect(
    page.getByText('Starting cash if you join now: $8,123.45'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Join Friends league' }).click();
  await expect(
    page.getByText('You joined Friends league with $8,123.45.'),
  ).toBeVisible();
  await expect(page.getByText('You are a member.')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/account-${testInfo.project.name}.png`,
    fullPage: true,
  });
});

test('lets administrators open enrollment and suspend membership with a reason', async ({
  page,
}) => {
  let enabled = false;
  let suspended = false;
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
          {
            id: 'a',
            name: 'Autumn league',
            season: 2026,
            enrollment_enabled: enabled ? 1 : 0,
          },
        ],
      },
    }),
  );
  await page.route('**/api/admin/competitions/a/members', (route) =>
    route.fulfill({
      json: {
        members: [
          {
            user_id: 'alice',
            username: 'gridiron_al',
            display_name: 'Alice',
            status: suspended ? 'SUSPENDED' : 'ACTIVE',
          },
        ],
      },
    }),
  );
  await page.route('**/api/admin/competitions/a/enrollment', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
    expect(route.request().postDataJSON()).toEqual({ enabled: true });
    enabled = true;
    await route.fulfill({ json: { enabled } });
  });
  await page.route(
    '**/api/admin/competitions/a/members/alice/status',
    async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        status: 'SUSPENDED',
        reason: 'Duplicate account review',
      });
      suspended = true;
      await route.fulfill({ json: { status: 'SUSPENDED' } });
    },
  );
  await page.goto('/account');
  await page.getByLabel('Competition', { exact: true }).selectOption('a');
  // The account page links to the administration pages.
  await page.getByRole('link', { name: 'Membership administration' }).click();
  await expect(page).toHaveURL(/\/admin\/a\/members$/);
  await expect(page.getByText('Enrollment: closed')).toBeVisible();
  await page.getByRole('button', { name: 'Open enrollment' }).click();
  await expect(page.getByText('Enrollment: open')).toBeVisible();
  await expect(page.getByText('gridiron_al (Alice) / active')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Suspend', exact: true }),
  ).toBeDisabled();
  await page
    .getByLabel('Reason for status change')
    .fill('Duplicate account review');
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  await expect(page.getByText('gridiron_al (Alice) / suspended')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();
});

test('lets administrators add players and open the next season after confirming', async ({
  page,
}) => {
  let opened = false;
  const additions: Record<string, unknown>[] = [];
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
  const proposals = [
    {
      playerId: 'nflverse:wr6',
      name: 'New Receiver',
      position: 'WR',
      team: 'DAL',
      games: 2,
      lastWeek: 17,
    },
  ];
  await page.route('**/api/admin/competitions/a/market/proposals', (route) =>
    route.fulfill({ json: { season: 2026, proposals } }),
  );
  await page.route('**/api/admin/competitions/a/market/overview', (route) =>
    route.fulfill({
      json: {
        competition: {
          status: 'ACTIVE',
          continuous: true,
          season: opened ? 2027 : 2026,
          initialized: true,
        },
        period: opened
          ? { id: 's', season: 2027, week: 1, status: 'OPEN', closesAt: 0 }
          : {
              id: 'p',
              season: 2026,
              week: 18,
              status: 'COMPLETED',
              closesAt: 0,
            },
        offseason: !opened,
        canAddPlayers: true,
        nextSeason: opened
          ? null
          : {
              season: 2027,
              cutoff: Date.UTC(2027, 8, 10, 0, 20),
              scheduleRetrievedAt: Date.now(),
              ready: true,
              code: null,
              message: null,
            },
      },
    }),
  );
  await page.route(
    '**/api/admin/competitions/a/market/players**',
    async (route) => {
      const request = route.request();
      if (
        request.method() === 'POST' &&
        request.postDataJSON().playerId === 'nflverse:wr6'
      ) {
        expect(request.headers()['x-csrf-token']).toBe('admin-csrf');
        expect(request.postDataJSON()).toEqual({
          playerId: 'nflverse:wr6',
          reason:
            'Proposed under D23: played 2 2026 games, most recently week 17.',
        });
        proposals.length = 0;
        additions.push({
          playerId: 'nflverse:wr6',
          name: 'New Receiver',
          position: 'WR',
          team: 'DAL',
          status: 'PENDING',
          entrySeason: null,
          entryWeek: null,
          reason: 'Proposed under D23',
        });
        return route.fulfill({
          json: { playerId: 'nflverse:wr6', status: 'PENDING' },
        });
      }
      if (request.method() === 'POST') {
        expect(request.headers()['x-csrf-token']).toBe('admin-csrf');
        expect(request.postDataJSON()).toEqual({
          playerId: 'nflverse:rookie',
          reason: 'First-round pick',
        });
        additions.push({
          playerId: 'nflverse:rookie',
          name: 'Rookie Passer',
          position: 'QB',
          team: 'CHI',
          status: 'PENDING',
          entrySeason: null,
          entryWeek: null,
          reason: 'First-round pick',
        });
        return route.fulfill({
          json: { playerId: 'nflverse:rookie', status: 'PENDING' },
        });
      }
      const search = new URL(request.url()).searchParams.get('search');
      return route.fulfill({
        json: {
          additions,
          candidates:
            search === 'Rookie'
              ? [
                  {
                    playerId: 'nflverse:rookie',
                    name: 'Rookie Passer',
                    position: 'QB',
                    team: 'CHI',
                  },
                ]
              : [],
        },
      });
    },
  );
  await page.route(
    '**/api/admin/competitions/a/market/next-season',
    async (route) => {
      expect(route.request().headers()['x-csrf-token']).toBe('admin-csrf');
      expect(route.request().postDataJSON()).toEqual({
        season: 2027,
        reason: 'Schedule reviewed',
      });
      opened = true;
      await route.fulfill({
        json: { periodId: 's', season: 2027, status: 'OPEN' },
      });
    },
  );
  await page.goto('/admin/a/market');
  const market = page.getByRole('region', { name: 'Market administration' });
  await expect(market.getByText('2026 week 18 / offseason')).toBeVisible();
  await expect(market.getByText(/Week 1 of 2027 locks at/)).toBeVisible();

  // D23 proposals need only the administrator's click.
  const proposed = market.getByRole('list', { name: 'Proposed additions' });
  await expect(
    proposed.getByText('New Receiver / WR / DAL / 2 games, last in week 17'),
  ).toBeVisible();
  await proposed.getByRole('button', { name: 'Add New Receiver' }).click();
  await expect(
    market.getByText(
      'New Receiver will enter at the next published settlement at the WR median price.',
    ),
  ).toBeVisible();
  await expect(
    market.getByText('Everyone who has played in 2026 is in the market.'),
  ).toBeVisible();

  await market.getByLabel('Search imported players').fill('Rookie');
  await market.getByRole('button', { name: 'Search' }).click();
  const add = market.getByRole('button', { name: 'Add Rookie Passer' });
  await expect(add).toBeDisabled();
  await market.getByLabel('Reason for addition').fill('First-round pick');
  await add.click();
  await expect(
    market.getByText(
      'Rookie Passer will enter at the next published settlement at the QB median price.',
    ),
  ).toBeVisible();
  await expect(
    market.getByText('Rookie Passer / QB / prices at the next settlement'),
  ).toBeVisible();

  const open = market.getByRole('button', { name: 'Open the 2027 season' });
  await expect(open).toBeDisabled();
  await market.getByLabel('Reason for opening').fill('Schedule reviewed');
  await open.click();
  expect(opened).toBe(false);
  await market.getByRole('button', { name: 'Confirm opening 2027' }).click();
  await expect(
    market.getByText('The 2027 season is open for week 1 trading.'),
  ).toBeVisible();
  await expect(market.getByText('2027 week 1 / open')).toBeVisible();
});
