import { test, expect, type Page } from '@playwright/test';
import { participantBrowser } from '../helpers/participant-browser';

const names = (page: Page) =>
  page
    .getByRole('region', { name: 'Holdings' })
    .locator('tbody th a')
    .allTextContents();

test('sorts holdings by any column, highest return first by default', async ({
  page,
}, info) => {
  const f = await participantBrowser(page);
  // Alex Rivers: +9.09%, value $600. Sam Fields: -11.11%, value $800.
  // Casey Moore: +25.00%, value $250.
  f.state.quantity = 10;
  f.state.basis = 55000;
  f.state.cash = 1000000 - 55000 - 90000 - 20000;
  f.state.extraHoldings = [
    {
      playerId: 'wr',
      name: 'Sam Fields',
      position: 'WR',
      quantity: 20,
      basisCents: 90000,
      priceCents: 4000,
    },
    {
      playerId: 'te',
      name: 'Casey Moore',
      position: 'TE',
      quantity: 5,
      basisCents: 20000,
      priceCents: 5000,
    },
  ];
  await page.goto('/competitions/a/portfolio');
  const table = page.getByRole('region', { name: 'Holdings' });
  const heading = (name: string) =>
    table.getByRole('columnheader', { name: new RegExp(`^${name}`) });
  await expect(heading('Return')).toHaveAttribute('aria-sort', 'descending');
  await expect(heading('Value')).toHaveAttribute('aria-sort', 'none');
  await expect
    .poll(() => names(page))
    .toEqual(['Casey Moore', 'Alex Rivers', 'Sam Fields']);
  await page.screenshot({
    path: `artifacts/holdings-sort-${info.project.name}.png`,
    fullPage: true,
  });

  // A name column starts A to Z, and a second click reverses it.
  await table.getByRole('button', { name: 'Player' }).click();
  await expect(heading('Player')).toHaveAttribute('aria-sort', 'ascending');
  await expect(heading('Return')).toHaveAttribute('aria-sort', 'none');
  await expect
    .poll(() => names(page))
    .toEqual(['Alex Rivers', 'Casey Moore', 'Sam Fields']);
  await table.getByRole('button', { name: 'Player' }).click();
  await expect
    .poll(() => names(page))
    .toEqual(['Sam Fields', 'Casey Moore', 'Alex Rivers']);

  // A number column starts highest first; the keyboard works too.
  const value = table.getByRole('button', { name: 'Value' });
  await value.focus();
  await page.keyboard.press('Enter');
  await expect(heading('Value')).toHaveAttribute('aria-sort', 'descending');
  await expect
    .poll(() => names(page))
    .toEqual(['Sam Fields', 'Alex Rivers', 'Casey Moore']);
  await page.keyboard.press('Enter');
  await expect(heading('Value')).toHaveAttribute('aria-sort', 'ascending');
  await expect
    .poll(() => names(page))
    .toEqual(['Casey Moore', 'Alex Rivers', 'Sam Fields']);
  // The column description still appears on hover.
  await value.hover();
  await expect(
    page.getByRole('tooltip', { name: 'Shares times price.' }),
  ).toBeVisible();

  // Team comes from the market rows; a player outside the market has none.
  await table.getByRole('button', { name: 'Team' }).click();
  await expect(heading('Team')).toHaveAttribute('aria-sort', 'ascending');
  await expect(table.locator('tbody td:nth-of-type(1)')).toHaveText([
    'CHI',
    'GB',
    'No team',
  ]);
  // A holding's name shows the points behind its price.
  await table.getByRole('link', { name: 'Alex Rivers' }).hover();
  const tip = page.getByRole('tooltip', { name: /Games behind this price/ });
  await expect(tip.locator('li')).toHaveText([
    /Dec 6\s*25\.00 pts/,
    /Nov 29\s*18\.00 pts/,
    /Nov 22\s*12\.00 pts/,
  ]);
  await table.getByRole('link', { name: 'Sam Fields' }).hover();
  await expect(
    page.getByRole('tooltip', { name: /No counted games yet/ }),
  ).toBeVisible();
});

test('sorts the player market by any column, highest price first by default', async ({
  page,
}, info) => {
  await participantBrowser(page);
  await page.goto('/competitions/a/market');
  const table = page.getByRole('region', { name: 'Player market' });
  const rows = () => table.locator('tbody th a').allTextContents();
  const heading = (name: string) =>
    table.getByRole('columnheader', { name: new RegExp(`^${name}`) });
  // The sort boxes are gone; the headings sort instead.
  await expect(page.getByLabel('Sort by')).toHaveCount(0);
  await expect(page.getByLabel('Order')).toHaveCount(0);
  await expect(heading('Price')).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(rows).toEqual(['Alex Rivers', 'Sam Fields']);
  await page.screenshot({
    path: `artifacts/market-sort-${info.project.name}.png`,
    fullPage: true,
  });
  await table.getByRole('button', { name: 'Price' }).click();
  await expect(heading('Price')).toHaveAttribute('aria-sort', 'ascending');
  await expect.poll(rows).toEqual(['Sam Fields', 'Alex Rivers']);
  // Team starts A to Z (CHI before GB), then reverses.
  await table.getByRole('button', { name: 'Team' }).click();
  await expect(heading('Team')).toHaveAttribute('aria-sort', 'ascending');
  await expect(heading('Price')).toHaveAttribute('aria-sort', 'none');
  await expect.poll(rows).toEqual(['Alex Rivers', 'Sam Fields']);
  await table.getByRole('button', { name: 'Team' }).click();
  await expect.poll(rows).toEqual(['Sam Fields', 'Alex Rivers']);
  // Filters still apply, and Reset filters restores the price order.
  await page
    .getByRole('combobox', { name: 'Position', exact: true })
    .selectOption('WR');
  await expect.poll(rows).toEqual(['Sam Fields']);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(heading('Price')).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(rows).toEqual(['Alex Rivers', 'Sam Fields']);
});
