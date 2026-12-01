import { test, expect } from '@playwright/test';
import { settlementDatabase, playerId } from '../helpers/settlement-database';
import { app, type AppBindings } from '../../src/worker/app';
import {
  prepareSettlement,
  publishSettlement,
} from '../../src/worker/settlement/service';

test('uses real authenticated D1 reads and trades through weekly publication', async ({
  page,
}) => {
  test.setTimeout(90000);
  const f = await settlementDatabase();
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  try {
    await f.run("UPDATE users SET role='user' WHERE id='alice'");
    // The browser uses the real Hono handlers and an isolated database. Only the
    // transport and test session are supplied here; the app has no auth bypass.
    await page.route('**/api/**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      const headers = new Headers(request.headers());
      headers.set('Origin', 'http://localhost');
      headers.set('Cookie', `__Host-fpm_session=${f.session.token}`);
      const response = await app.request(
        `http://localhost${url.pathname}${url.search}`,
        {
          method: request.method(),
          headers,
          ...(request.method() === 'POST' ? { body: request.postData() } : {}),
        },
        env,
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });
    await page.goto('/competitions');
    await page.getByRole('link', { name: /Test a/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Your season at a glance' }),
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Competition navigation' })
      .getByRole('link', { name: 'Market', exact: true })
      .click();
    await page
      .getByRole('region', { name: 'Player market', exact: true })
      .getByRole('link')
      .click();
    await page.getByLabel('Whole shares').fill('5');
    await page.getByRole('button', { name: 'Preview trade' }).click();
    await expect(page.getByText('$350.00', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Confirm purchase' }).click();
    await expect(
      page.getByText(/Trade confirmed: 5 shares bought/),
    ).toBeVisible();
    expect(
      await f.first(
        "SELECT COUNT(*) count FROM trades WHERE competition_id='a'",
      ),
    ).toMatchObject({ count: 1 });
    await f.lock();
    const preview = await prepareSettlement(f.db, 'a', 'p-a');
    await page.getByRole('button', { name: 'Refresh data' }).click();
    await expect(
      page.getByRole('button', { name: 'Preview trade' }),
    ).toBeDisabled();
    await expect(
      page.getByText('Posted share price: $70.00. No real money is involved.'),
    ).toBeVisible();
    await f.run("UPDATE users SET role='admin' WHERE id='alice'");
    await publishSettlement(
      f.db,
      'a',
      preview.id,
      'alice',
      'Browser fixture publication',
    );
    await f.run("UPDATE users SET role='user' WHERE id='alice'");
    await page.getByRole('button', { name: 'Refresh data' }).click();
    await expect(
      page.getByText('Posted share price: $70.35. No real money is involved.'),
    ).toBeVisible();
    await f.run('UPDATE players SET status=? WHERE id=?', 'RELEASED', playerId);
    await page.getByRole('button', { name: 'Refresh data' }).click();
    await expect(
      page.getByText('Purchases are unavailable for this player.'),
    ).toBeVisible();
    await page
      .getByRole('combobox', { name: 'Action', exact: true })
      .selectOption('SELL');
    await page.getByLabel('Whole shares').fill('2');
    await page.getByRole('button', { name: 'Preview trade' }).click();
    await page.getByRole('button', { name: 'Confirm sale' }).click();
    await expect(
      page.getByText(/Trade confirmed: 2 shares sold/),
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Competition navigation' })
      .getByRole('link', { name: 'Portfolio', exact: true })
      .click();
    await expect(
      page.getByText('$10,001.75', { exact: true }).first(),
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Competition navigation' })
      .getByRole('link', { name: 'Rankings' })
      .click();
    await expect(
      page.getByRole('row', { name: /alice_fpm \(you\)/ }),
    ).toContainText('$10,001.75');
    await page.getByLabel('Ranking window').selectOption('weekly');
    await expect(
      page.getByText('Membership began after this window opened.'),
    ).toBeVisible();
    expect(
      await f.first(
        'SELECT quantity FROM holdings WHERE competition_id=? AND user_id=? AND player_id=?',
        'a',
        'alice',
        playerId,
      ),
    ).toMatchObject({ quantity: 3 });
  } finally {
    await f.close();
  }
});
