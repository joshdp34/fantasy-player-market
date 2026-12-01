import { test, expect } from '@playwright/test';

test('navigates and reloads a nested page', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Fantasy Player Market');
  await expect(
    page.getByRole('heading', {
      name: 'Your read on the game. Your portfolio.',
    }),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/overview-${testInfo.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Portfolio' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Your portfolio', exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Your portfolio', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test('links the privacy policy and terms of service from the footer', async ({
  page,
}) => {
  await page.goto('/');
  const legal = page.getByRole('navigation', { name: 'Legal' });
  await legal.getByRole('link', { name: 'Privacy' }).click();
  await expect(
    page.getByRole('heading', { name: 'Privacy policy' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'jdp3430@gmail.com' }).first(),
  ).toHaveAttribute('href', 'mailto:jdp3430@gmail.com');
  await legal.getByRole('link', { name: 'Terms' }).click();
  await expect(
    page.getByRole('heading', { name: 'Terms of service' }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Terms of service' }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test('renders the local sample market with no trade controls', async ({
  page,
}) => {
  await page.goto('/market');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(
    page.getByText(
      'Fictional players and prices for this preview. Trading is unavailable.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: '$70.90' })).toBeVisible();
  await expect(page.getByRole('button', { name: /buy|sell/i })).toHaveCount(0);
});

test('checks the real local D1 binding and JSON API fallbacks', async ({
  request,
}) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({
    status: 'ok',
    service: 'fpm',
    database: 'ready',
  });
  for (const path of ['/api', '/api/missing', '/api/auth/callback']) {
    const missing = await request.get(path, {
      headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
    });
    expect(missing.status()).toBe(404);
    expect(missing.headers()['content-type']).toContain('application/json');
  }
});

test('provides a page-not-found route', async ({ page }) => {
  await page.goto('/does-not-exist');
  await expect(
    page.getByRole('heading', { name: "That page isn't here." }),
  ).toBeVisible();
});

test('shows NFL retrieval and source timestamps separately from prices', async ({
  page,
}) => {
  await page.route('**/api/data-status', (route) =>
    route.fulfill({
      json: {
        latest: {
          season: 2025,
          week: 1,
          retrievedAt: '2026-11-25T14:00:00Z',
          completedAt: '2026-11-25T14:01:00Z',
          sourceUpdatedAt: [
            { name: 'stats', updatedAt: '2026-11-25T13:00:00Z' },
          ],
          unresolvedCount: 1,
        },
      },
    }),
  );
  await page.goto('/market');
  const updates = page.getByRole('complementary', { name: 'NFL data updates' });
  await expect(updates).toContainText('NFL 2025, week 1: received');
  await expect(updates).toContainText(
    'Prices update after settlement approval.',
  );
  await updates.getByText('Source update times').click();
  await expect(updates.locator('time')).toHaveCount(2);
  expect(await updates.locator('time').first().getAttribute('datetime')).toBe(
    '2026-11-25T14:00:00Z',
  );
});
