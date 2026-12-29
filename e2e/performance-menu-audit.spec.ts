import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import {
  handleCatalogPublicRequest,
  type PublicCatalogStore,
} from '../supabase/functions/catalog-public/catalog';
import catalog from './menu/fixtures/approved-v14-catalog.json';

const SHOP = catalog.shopId;
const CATALOG = 'http://127.0.0.1:4189/catalog-public';
let server: Server;
let revisionPrice = catalog.products[0]!.priceMinor;
let shopActive = true;
let requests: Array<{ conditional: string | null; status: number; bytes: number }> = [];
let storeMethods = 0;
const count = <T>(value: T) => {
  storeMethods++;
  return Promise.resolve(value);
};
const store: PublicCatalogStore = {
  getShop: (id) => count(id === SHOP ? { id, active: shopActive } : null),
  listCategories: () =>
    count(
      catalog.categories.map((c) => ({
        id: c.id,
        shop_id: SHOP,
        slug: c.slug,
        name: c.name,
        description: c.description,
        active: c.active,
        sort_order: c.sortOrder,
      })),
    ),
  listProducts: () =>
    count(
      catalog.products.map((p, i) => ({
        id: p.id,
        shop_id: SHOP,
        category_id: p.categoryId,
        slug: p.slug,
        name: p.name,
        description: p.description,
        price_minor: i === 0 ? revisionPrice : p.priceMinor,
        image_key: null,
        family: p.family,
        best_seller: p.bestSeller,
        active: p.active,
        sold_out: p.soldOut,
        is_combo: p.isCombo,
        sort_order: p.sortOrder,
      })),
    ),
  listModifiers: () =>
    count(
      catalog.modifiers.map((m) => ({
        id: m.id,
        shop_id: SHOP,
        name: m.name,
        price_minor: m.priceMinor,
        standalone_product_id: m.standaloneProductId,
        active: m.active,
        sort_order: m.sortOrder,
      })),
    ),
  listProductModifierLinks: () =>
    count(
      catalog.productModifierLinks.map((l) => ({
        shop_id: SHOP,
        product_id: l.productId,
        modifier_id: l.modifierId,
        max_quantity: l.maxQuantity,
        sort_order: l.sortOrder,
      })),
    ),
  listComboBeverageOptions: () => count([]),
  resolveImageUrl: () => null,
  getPublishedOrderingProjection: () =>
    count({ shop: catalog.shop, ordering: catalog.ordering as never }),
};
test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', CATALOG);
    if (url.pathname !== '/catalog-public') {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === 'string') headers.set(key, value);
    const response = await handleCatalogPublicRequest(
      new Request(url, { method: req.method ?? 'GET', headers }),
      store,
    );
    const body = Buffer.from(await response.arrayBuffer());
    if (req.method === 'GET')
      requests.push({
        conditional: headers.get('if-none-match'),
        status: response.status,
        bytes: body.length,
      });
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(4189, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
test.beforeEach(() => {
  requests = [];
  storeMethods = 0;
  revisionPrice = catalog.products[0]!.priceMinor;
  shopActive = true;
});
for (const profile of [
  { name: 'desktop', width: 1440, height: 960, latency: 100, bytesPerSecond: 1_250_000, cpu: 1 },
  { name: 'mobile-slow', width: 390, height: 844, latency: 450, bytesPerSecond: 200_000, cpu: 4 },
]) {
  test(`${profile.name}: real Chromium cold Home, Menu interaction, conditional catalog refresh`, async ({
    page,
    context,
  }, info) => {
    await page.setViewportSize({ width: profile.width, height: profile.height });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: profile.latency,
      downloadThroughput: profile.bytesPerSecond,
      uploadThroughput: profile.bytesPerSecond / 2,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
    const started = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /Burgers worth/ })).toBeVisible();
    const heroMs = Date.now() - started;
    await expect(page.locator('.feature-grid [data-product]').first()).toBeVisible({
      timeout: 30_000,
    });
    const catalogMs = Date.now() - started;
    await page.screenshot({ path: info.outputPath(`${profile.name}-home.png`) });
    const resources = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((e) => {
        const r = e as PerformanceResourceTiming;
        return {
          type: r.initiatorType,
          transfer: r.transferSize,
          encoded: r.encodedBodySize,
          url: new URL(r.name).pathname,
        };
      }),
    );
    const nav = Date.now();
    await page.getByRole('link', { name: 'Explore our menu' }).click();
    await expect(page.getByRole('heading', { name: 'Our menu' })).toBeVisible();
    const navigationMs = Date.now() - nav;
    const item = page.locator('.product:not(:disabled)').first();
    await expect(item).toBeVisible();
    const tap = Date.now();
    await item.click();
    await expect(page.getByRole('button', { name: /^Add · EGP/ })).toBeVisible();
    const productMs = Date.now() - tap;
    await page.screenshot({ path: info.outputPath(`${profile.name}-product.png`) });
    await expect.poll(() => requests.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const bodyBytes = requests.map((r) => r.bytes);
    const storeMethodsAfterFirstTwo = storeMethods;
    const first = requests[0]!;
    const repeat = requests[1]!;
    expect(first.status).toBe(200);
    expect(first.bytes).toBeGreaterThan(50_000);
    if (process.env['TUX_EXPECT_CONDITIONAL_304'] === '1') {
      expect(repeat.conditional).not.toBeNull();
      expect(repeat.status).toBe(304);
      expect(repeat.bytes).toBe(0);
      // Chromium must merge its validated HTTP-cache representation, not
      // expose a bodyless 304 to the app's public-catalog parser.
      const verified = await page.evaluate(
        async (url) => {
          const response = await fetch(url, { cache: 'no-cache' });
          return {
            status: response.status,
            body: (await response.json()) as { shopId: string; revision: string },
          };
        },
        CATALOG + '?shopId=' + SHOP + '&schemaVersion=2',
      );
      expect(verified.status).toBe(200);
      expect(verified.body.shopId).toBe(SHOP);
      expect(requests.at(-1)?.status).toBe(304);
      await expect(page.locator('.catalog-banner')).toHaveCount(0);
      await page.getByRole('button', { name: 'Close dialog' }).click();
      revisionPrice += 100;
      await page.waitForTimeout(600);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const changed = page.locator('[data-product="' + catalog.products[0]!.id + '"]').first();
      await expect(changed).toContainText('EGP ' + String(revisionPrice / 100));
      expect(requests.at(-1)?.status).toBe(200);
      await expect(page.locator('.catalog-banner')).toHaveCount(0);
    }
    const metrics = {
      profile,
      heroMs,
      catalogMs,
      navigationMs,
      productMs,
      requests: requests.slice(0, 2),
      bodyBytes,
      storeMethodsAfterFirstTwo,
      resources,
    };
    console.log('PERF_MENU', JSON.stringify(metrics));
    await info.attach('metrics', {
      body: JSON.stringify(metrics, null, 2),
      contentType: 'application/json',
    });
  });
}

test('mobile Home carousel: callbacks while on screen and off screen', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame.bind(window);
    Object.defineProperty(window, '__tuxAuditFrameCount', { value: 0, writable: true });
    const count = window as unknown as { __tuxAuditFrameCount: number };
    window.requestAnimationFrame = (cb) =>
      original((time) => {
        count.__tuxAuditFrameCount++;
        cb(time);
      });
  });
  await page.goto('/');
  const rail = page.locator('.feature-grid');
  await expect(rail.locator('[data-product]').first()).toBeVisible();
  await rail.scrollIntoViewIfNeeded();
  const visible = await rail.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight;
  });
  expect(visible).toBe(true);
  const measure = () =>
    page.evaluate(async () => {
      const count = window as unknown as { __tuxAuditFrameCount: number };
      const first = count.__tuxAuditFrameCount;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return count.__tuxAuditFrameCount - first;
    });
  const visibleFrames = await measure();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => rail.evaluate((el) => el.getBoundingClientRect().bottom <= 0)).toBe(true);
  await page.waitForTimeout(500);
  const hiddenFrames = await measure();
  await rail.scrollIntoViewIfNeeded();
  const resumedFrames = await measure();
  console.log('PERF_CAROUSEL', JSON.stringify({ visibleFrames, hiddenFrames, resumedFrames }));
  expect(visibleFrames).toBeGreaterThan(30);
  expect(resumedFrames).toBeGreaterThan(30);
  if (process.env['TUX_EXPECT_OFFSCREEN_PAUSE'] === '1') expect(hiddenFrames).toBeLessThan(5);
  await page.screenshot({ path: info.outputPath('carousel-resumed-mobile.png') });
});
