import { test, expect } from '@playwright/test';
import { participantBrowser } from '../helpers/participant-browser';

test('joins, researches, trades and follows a published settlement', async ({
  page,
}, info) => {
  const f = await participantBrowser(page);
  f.state.admitted = false;
  await page.goto('/account');
  await expect(
    page.getByText('Starting cash if you join now: $10,000.00'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Join Autumn league' }).click();
  await expect(
    page.getByText('You joined Autumn league with $10,000.00.'),
  ).toBeVisible();
  await page.goto('/competitions');
  await page.getByRole('link', { name: /Autumn league/ }).click();
  await expect(
    page.getByText('$10,000.00', { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/dashboard-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Market', exact: true })
    .click();
  await page
    .getByRole('combobox', { name: 'Position', exact: true })
    .selectOption('QB');
  await expect(page.getByRole('link', { name: 'Sam Fields' })).toHaveCount(0);
  await page.getByLabel('Minimum price ($)').fill('100');
  await expect(page.getByText('No players match these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Reset filters' }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/market-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByLabel('Find a player').fill('Alex');
  await page.getByRole('link', { name: 'Alex Rivers', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeEnabled();
  await page.getByLabel('Whole shares').fill('5');
  await page.getByRole('button', { name: 'Preview trade' }).click();
  await expect(page.getByText('$300.00', { exact: true })).toBeVisible();
  expect(f.state.trades).toHaveLength(0);
  await page
    .getByRole('button', { name: 'Confirm purchase' })
    .evaluate((element) => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });
  await expect(
    page.getByText(/Trade confirmed: 5 shares bought/),
  ).toBeVisible();
  expect(f.state.trades).toHaveLength(1);
  await expect(
    page.getByRole('button', { name: 'Refresh data' }),
  ).toBeEnabled();
  await page.screenshot({
    path: `artifacts/player-${info.project.name}.png`,
    fullPage: true,
  });
  f.publish();
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(
    page.getByText('Posted share price: $66.00. No real money is involved.'),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Portfolio', exact: true })
    .click();
  await expect(
    page.getByText('$10,030.00', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText('$9,700.00', { exact: true }).first(),
  ).toBeVisible();
  await page.getByText('View chart values', { exact: true }).click();
  await expect(
    page.getByRole('cell', { name: '$10,030.00', exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/portfolio-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Rankings' })
    .click();
  await expect(
    page.getByRole('row', { name: /alice_fpm \(you\)/ }),
  ).toContainText('+0.30%');
  await page.getByLabel('Ranking window').selectOption('four-week');
  await expect(
    page.getByText('The full ranking period has not completed.'),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/rankings-${info.project.name}.png`,
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test('recovers a lost execution response after reload with the same request', async ({
  page,
}) => {
  const f = await participantBrowser(page);
  f.state.failOnce = true;
  await page.goto('/competitions/a/players/qb');
  await page.getByLabel('Whole shares').fill('2');
  await page.getByRole('button', { name: 'Preview trade' }).click();
  await page.getByRole('button', { name: 'Confirm purchase' }).click();
  await expect(
    page.getByRole('button', { name: 'Retry same trade' }),
  ).toBeEnabled();
  expect(f.state.trades).toHaveLength(1);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Unconfirmed trade' }),
  ).toBeVisible();
  f.state.market.status = 'LOCKED';
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(
    page.getByRole('button', { name: 'Refresh data' }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Retry same trade' }).click();
  await expect(
    page.getByText(/Trade confirmed: 2 shares bought/),
  ).toBeVisible();
  expect(f.state.requests).toHaveLength(2);
  expect(f.state.requests[0]).toEqual(f.state.requests[1]);
  expect(f.state.trades).toHaveLength(1);
});

test('requires a new preview after stale prices and enforces read-only states', async ({
  page,
}) => {
  const f = await participantBrowser(page);
  f.state.staleOnce = true;
  await page.goto('/competitions/a/players/qb');
  await page.getByRole('button', { name: 'Preview trade' }).click();
  await page.getByRole('button', { name: 'Confirm purchase' }).click();
  await expect(
    page.getByText(/Prices changed. Request a new preview./),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Confirm purchase' }),
  ).toHaveCount(0);
  expect(f.state.trades).toHaveLength(0);
  await page.getByRole('button', { name: 'Preview trade' }).click();
  await page.getByRole('button', { name: 'Confirm purchase' }).click();
  await expect(page.getByText(/Trade confirmed/)).toBeVisible();
  expect(f.state.requests[1]?.priceVersionId).toBe('v2');
  expect(f.state.requests[1]?.idempotencyKey).not.toBe(
    f.state.requests[0]?.idempotencyKey,
  );
  f.state.market.memberStatus = 'SUSPENDED';
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeDisabled();
  await expect(
    page.getByText(/Your membership is suspended/).first(),
  ).toBeVisible();
});

test('displays preview violations and recovers failed reads', async ({
  page,
}) => {
  const f = await participantBrowser(page);
  await page.goto('/competitions/a/players/qb');
  await page.getByLabel('Whole shares').fill('50');
  await page.getByRole('button', { name: 'Preview trade' }).click();
  await expect(
    page.getByText('The resulting position exceeds the concentration limit.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Confirm purchase' }),
  ).toHaveCount(0);
  f.state.failReads = true;
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(page.getByText('Market could not be refreshed.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeDisabled();
  f.state.failReads = false;
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeEnabled();
  f.state.market.cutoff = Date.now() - 1000;
  await page.getByRole('button', { name: 'Refresh data' }).click();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeDisabled();
  await expect(page.getByText('LOCKED', { exact: true })).toBeVisible();
});

test('calculates the reference price and short histories with keyboard-accessible values', async ({
  page,
}, info) => {
  await page.goto('/rules');
  await expect(page.getByText('$65.23', { exact: true }).first()).toBeVisible();
  await page.getByLabel('Third-newest points').fill('');
  await expect(page.getByText(/Calculated next price/)).not.toContainText(
    '$65.23',
  );
  await page.getByLabel('Third-newest points').fill('12');
  await page.getByText('How the calculation works', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Newest-first weights/)).toBeVisible();
  await page.getByLabel('Opening shares outstanding').fill('-1');
  await expect(page.getByRole('status')).toContainText(
    'startingSharesOutstanding',
  );
  await page.getByLabel('Opening shares outstanding').fill('500');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/rules-${info.project.name}.png`,
    fullPage: true,
  });
});

test('labels final standings and closes trading during the offseason', async ({
  page,
}) => {
  const f = await participantBrowser(page);
  f.state.market.status = 'OFFSEASON';
  f.state.market.week = 19;
  await page.goto('/competitions/a/rankings');
  await expect(page.getByText('2026 season complete')).toBeVisible();
  await expect(
    page.getByText(
      'Final standings for the 2026 regular season, from its week 18 settlement.',
      { exact: false },
    ),
  ).toBeVisible();
  await page.getByLabel('Ranking window').selectOption('season-to-date');
  await expect(page.getByText(/value entering the season/)).toBeVisible();
  await page.goto('/competitions/a/players/qb');
  await expect(
    page.getByText(
      'The regular season is over. Trading reopens with week 1 of the next season.',
    ),
  ).toBeVisible();
});

test('shows player locks and orders a locked player while the week is open (D35)', async ({
  page,
}) => {
  const f = await participantBrowser(page);
  const [qb, wr] = f.state.market.prices as { locksAt?: number }[];
  qb!.locksAt = Date.now() - 1000;
  wr!.locksAt = Date.now() + 86400000;
  await page.goto('/competitions');
  await page.getByRole('link', { name: /Autumn league/ }).click();
  await page
    .getByRole('navigation', { name: 'Competition navigation' })
    .getByRole('link', { name: 'Market', exact: true })
    .click();
  const row = (name: string) =>
    page.getByRole('row').filter({ has: page.getByRole('link', { name }) });
  await expect(row('Alex Rivers').getByRole('cell').nth(2)).toHaveText(
    'Locked',
  );
  await expect(row('Sam Fields').getByRole('cell').nth(2)).not.toHaveText(
    'Locked',
  );
  await page.getByLabel('Tradable now').check();
  await expect(page.getByRole('link', { name: 'Alex Rivers' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sam Fields' })).toBeVisible();
  await page.getByLabel('Tradable now').uncheck();
  await page.getByRole('link', { name: 'Alex Rivers', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Preview trade' }),
  ).toBeDisabled();
  await expect(
    page.getByRole('heading', { name: 'Place an order' }),
  ).toBeVisible();
});
