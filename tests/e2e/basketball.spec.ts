import { test, expect } from '@playwright/test';
import { participantBrowser } from '../helpers/participant-browser';

// A fictional men's college basketball competition (D33). Browser-only data.
test('shows a basketball competition with its positions, stats and rules', async ({
  page,
}) => {
  await participantBrowser(page, { league: 'NCAAM' });
  await page.goto('/competitions');
  await expect(
    page.getByText(/Men's college basketball · 2025-26 season/),
  ).toBeVisible();
  await page.getByRole('link', { name: /Winter league/ }).click();
  await expect(
    page.getByText("2025-26 / Men's college basketball player market"),
  ).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Market', exact: true })
    .click();
  const position = page.getByRole('combobox', {
    name: 'Position',
    exact: true,
  });
  await expect(position.locator('option')).toHaveText([
    'All positions',
    'G',
    'F',
  ]);
  await position.selectOption('F');
  await expect(page.getByRole('link', { name: 'Jordan Vale' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Casey Holt' })).toBeVisible();
  await position.selectOption('');
  // Teams show by name, and the filter lists names in order.
  const market = page.getByRole('region', { name: 'Player market' });
  await expect(
    market
      .getByRole('row', { name: /Jordan Vale/ })
      .getByRole('cell')
      .nth(1),
  ).toHaveText('Lakeside');
  await expect(
    page.getByRole('combobox', { name: 'Team' }).locator('option'),
  ).toHaveText(['All teams', 'Hillcrest', 'Lakeside']);
  // The name shows the five games behind the price.
  await market.getByRole('link', { name: 'Jordan Vale' }).hover();
  await expect(
    page
      .getByRole('tooltip', { name: /Games behind this price/ })
      .locator('li'),
  ).toHaveCount(5);

  await page.getByRole('link', { name: 'Jordan Vale', exact: true }).click();
  await expect(
    page.getByText(
      /Each trade moves the price until his team's first tip-off of the week/,
    ),
  ).toBeVisible();
  await expect(page.getByText('Hillcrest at Lakeside')).toBeVisible();
  await expect(page.getByText('Lakeside at Riverton')).toBeVisible();
  await page.getByText(/30\.00 points · played/).click();
  const stats = page.getByRole('table', { name: /Raw statistics/ });
  await expect(stats.getByRole('rowheader')).toHaveText([
    'Points',
    'Rebounds',
    'Assists',
    'Steals',
    'Blocks',
    'Turnovers',
    'Minutes',
  ]);
  await expect(
    stats
      .getByRole('row', { name: /Minutes/ })
      .getByRole('cell')
      .last(),
  ).toHaveText('Not scored');

  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Rules', exact: true })
    .click();
  await expect(
    page.getByText(/Until a player locks, each trade moves his price/),
  ).toBeVisible();
  await expect(page.getByText(/conference tournament/)).toBeVisible();
  await expect(page.getByLabel('Fifth-newest points')).toHaveValue('15');
  await expect(page.getByLabel('Sixth-newest points')).toHaveCount(0);
  await expect(page.getByRole('rowheader', { name: 'Rebounds' })).toBeVisible();
  await expect(
    page.getByText("No Men's college basketball data has been imported yet."),
  ).toBeVisible();
});
