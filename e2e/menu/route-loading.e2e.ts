import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

test('cold home keeps unrelated route modules deferred and failed tracking load preserves the bag', async ({
  page,
}) => {
  const paths: string[] = [];
  page.on('request', (req) => paths.push(new URL(req.url()).pathname));
  await page.route('https://catalog.test/**', (route) => route.fulfill({ json: catalog }));
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Explore our menu/i }).first()).toBeVisible();
  await expect(page.locator('.product:not(:disabled)').first()).toBeVisible();
  // The actual compiled JS is requested only when the corresponding route opens.
  expect(
    paths.filter((path) =>
      /\/(TrackOrder|CustomerAccountPanel|OrderHistoryPage|PrivacyNotice|TermsNotice)-.*\.js$/.test(
        path,
      ),
    ),
  ).toEqual([]);
  await page
    .getByRole('link', { name: /Explore our menu/i })
    .first()
    .click();
  await page.locator('.product:not(:disabled)').first().click();
  await page.getByRole('button', { name: /^Add · EGP/ }).click();
  const savedCart = await page.evaluate(() => localStorage.getItem('tux-cart'));
  expect(savedCart).not.toBeNull();
  const trackChunk = /\/assets\/TrackOrder-.*\.js$/;
  await page.route(trackChunk, async (route) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1100));
    await route.abort('failed');
  });
  await page.getByRole('link', { name: 'Track order' }).click();
  await expect(page.getByText('Loading…', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'TUX home' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('This page could not load');
  await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'TUX home' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toEqual(savedCart);
  await page.unroute(trackChunk);
  await page.getByRole('button', { name: 'Reload page' }).click();
  await expect(page.getByRole('heading', { name: 'Track your order' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toEqual(savedCart);
});

test('direct tracking link never downloads the home hero', async ({ page }) => {
  const paths: string[] = [];
  page.on('request', (req) => paths.push(new URL(req.url()).pathname));
  await page.route('https://catalog.test/**', (route) => route.fulfill({ json: catalog }));
  await page.goto('/track-order');
  await expect(page.getByRole('heading', { name: 'Track your order' })).toBeVisible();
  expect(paths.filter((path) => /\/double-tuxify-.*\.(jpg|webp)$/.test(path))).toEqual([]);
});

test('hero uses compact source on supported browsers and retains the original JPEG fallback', async ({
  browser,
}) => {
  for (const legacy of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      if (legacy)
        await page.addInitScript(() => {
          const original = CSS.supports.bind(CSS);
          Object.defineProperty(CSS, 'supports', {
            value: (property: string, value?: string) =>
              value?.includes('image-set(')
                ? false
                : value === undefined
                  ? original(property)
                  : original(property, value),
          });
        });
      const loaded: string[] = [];
      page.on('response', (response) => {
        if (response.ok()) loaded.push(new URL(response.url()).pathname);
      });
      // Keep catalog intentionally empty so a product card cannot independently request the original JPEG.
      await page.route('https://catalog.test/**', (route) =>
        route.fulfill({
          json: {
            ...catalog,
            products: [],
            modifiers: [],
            productModifierLinks: [],
            comboBeverageOptions: [],
          },
        }),
      );
      const response = page.waitForResponse(
        (resp) =>
          resp.ok() &&
          (legacy
            ? /\/double-tuxify-[^-]+\.jpg$/.test(new URL(resp.url()).pathname)
            : /\/double-tuxify-hero-.*\.webp$/.test(new URL(resp.url()).pathname)),
      );
      await page.goto('/');
      await expect(page.getByRole('link', { name: /Explore our menu/i }).first()).toBeVisible();
      await response;
      expect(loaded.some((path) => /\/double-tuxify-hero-.*\.webp$/.test(path))).toBe(!legacy);
      expect(loaded.some((path) => /\/double-tuxify-[^-]+\.jpg$/.test(path))).toBe(legacy);
    } finally {
      await page.close();
    }
  }
});
