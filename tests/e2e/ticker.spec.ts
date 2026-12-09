import { test, expect } from '@playwright/test';
import { participantBrowser } from '../helpers/participant-browser';

test('scrolls the biggest movers by position on every page', async ({
  page,
}, info) => {
  const f = await participantBrowser(page);
  f.state.ticker = true;
  for (const route of ['/', '/account', '/competitions/a/market']) {
    await page.goto(route);
    const ticker = page.getByRole('region', {
      name: 'Biggest price moves since last week, week 2',
    });
    await expect(ticker).toBeVisible();
    // QB comes before WR, and each mover shows its price and change.
    await expect(ticker.locator('.ticker-run').first()).toHaveText(
      /QB.*Alex Rivers.*CHI.*\$60\.00.*\+4\.25%.*WR.*Sam Fields.*GB.*\$40\.00.*-2\.50%/,
    );
  }
  await page.screenshot({
    path: `artifacts/ticker-${info.project.name}.png`,
  });
  const ticker = page.getByRole('region', { name: /Biggest price moves/ });
  // The copy that makes the loop seamless is hidden from assistive technology.
  await expect(ticker.getByRole('link', { name: /Alex Rivers/ })).toHaveCount(
    1,
  );
  const pause = ticker.getByRole('button', { name: /Pause|Play/ });
  const pressed = await pause.getAttribute('aria-pressed');
  await pause.click();
  await expect(pause).toHaveAttribute(
    'aria-pressed',
    pressed === 'true' ? 'false' : 'true',
  );
  await ticker.getByRole('link', { name: /Alex Rivers/ }).click();
  await expect(page).toHaveURL(/\/competitions\/a\/players\/qb$/);
});

test('hides the ticker for visitors', async ({ page }) => {
  await participantBrowser(page);
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { user: null, csrfToken: null } }),
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(
    page.getByRole('region', { name: /Biggest price moves/ }),
  ).toHaveCount(0);
});

test('describes table columns on hover and keyboard focus', async ({
  page,
}, info) => {
  await participantBrowser(page);
  await page.goto('/competitions/a/market');
  const market = page.getByRole('region', { name: 'Player market' });
  const gap = market.getByText('Value gap', { exact: true });
  // Scrolling closes the tooltip, so scroll before hovering.
  await gap.scrollIntoViewIfNeeded();
  await gap.hover();
  const tip = page.getByRole('tooltip', { name: /How far the target is/ });
  await expect(tip).toBeVisible();
  await page.screenshot({
    path: `artifacts/column-help-${info.project.name}.png`,
  });
  await page.mouse.move(0, 0);
  await expect(tip).toBeHidden();
  // Market headings are sort buttons, and keyboard focus lands on them.
  const heading = market.getByRole('button', { name: 'Closed demand' });
  await heading.focus();
  await expect(
    page.getByRole('tooltip', { name: /Net buying in the last settled week/ }),
  ).toBeVisible();
  await heading.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(heading).toHaveAccessibleDescription(
    /Net buying in the last settled week/,
  );
});
