import { test, expect } from '@playwright/test';
import { participantBrowser } from '../helpers/participant-browser';

test('charts a player price over 24 hours, the past week and all time', async ({
  page,
}, info) => {
  await participantBrowser(page);
  await page.goto('/competitions/a/players/qb');
  const chart = page.getByRole('figure', { name: /price over time/ });
  const range = chart.getByRole('group', { name: 'Time range' });
  // The past week is the default view.
  await expect(
    range.getByRole('button', { name: 'Past week' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(chart).toContainText('From $58.00 to $60.00 (+3.45%)');
  await expect(chart.getByRole('img')).toBeVisible();
  await page.screenshot({
    path: `artifacts/price-path-${info.project.name}.png`,
    fullPage: true,
  });
  await range.getByRole('button', { name: '24 hours' }).click();
  await expect(chart).toContainText('From $59.50 to $60.00 (+0.84%)');
  await chart.getByText('View price changes').click();
  await expect(
    chart.getByRole('region', { name: /values/ }).getByRole('row'),
  ).toHaveCount(4);
  await range.getByRole('button', { name: 'All time' }).click();
  await expect(chart).toContainText('From $58.00 to $60.00');
  await expect(range.getByRole('button', { name: 'All time' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});
