import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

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
