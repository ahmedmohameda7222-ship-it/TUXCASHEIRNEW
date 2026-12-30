import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

test('every public route has coherent primary and navigation state', async ({ page }, info) => {
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
    route.fulfill({ json: catalog, headers: { 'access-control-allow-origin': '*' } }),
  );
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  for (const path of [
    '/menu',
    '/order-now',
    '/tux-burger',
    '/tuxify',
    '/hawawshi',
    '/fries',
    '/combos',
    '/drinks',
    '/products/burgers',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Our menu', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Menu', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1);
  }
  await page.screenshot({ path: info.outputPath('legacy-menu.png') });
  await page.goto('/track-order');
  await expect(nav.getByRole('link', { name: 'Track order' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const heading = page.getByRole('heading', { name: 'Track your order' });
  const card = page.locator('.tracking-card');
  await expect(heading).toBeVisible();
  await expect(card.getByRole('link', { name: 'Explore our menu' })).toHaveClass('primary');
  const [headBox, cardBox] = await Promise.all([heading.boundingBox(), card.boundingBox()]);
  expect(Math.abs(headBox!.x - cardBox!.x)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('empty-tracking.png') });
  for (const [path, title] of [
    ['/privacy', 'Privacy policy'],
    ['/terms', 'Terms of service'],
    ['/not-a-real-tux-page', 'Page not found'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(path.slice(1) + '.png'), fullPage: true });
  }
});
