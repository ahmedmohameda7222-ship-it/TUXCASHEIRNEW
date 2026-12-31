import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { blockExternal } from './ui-redesign-visual-fixtures';
import {
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
  SHOP,
} from './worker-system-color-test-helpers';

const extraCategory = '30000000-0000-4000-8000-000000000022';
const names = [
  'Extra Smashed Patty',
  'Bacon',
  'Cheese',
  'Ranch',
  'Mushroom',
  'Caramelized Onion',
  'Jalapeno',
  'Tux Sauce',
  'Extra Bun',
  'Pickle',
  'Mozzarella Cheese',
  'Tux Hawawshi Sauce',
  'Cup BBQ',
  'Cup Ketchup',
  'Cup Sweet Chili',
  'Cup Hot Sauce',
];
const profiles = [
  { n: '2560-150-proxy', w: 1707, h: 960, dpr: 1.5 },
  { n: '1920-125-proxy', w: 1536, h: 864, dpr: 1.25 },
  { n: '1440', w: 1440, h: 900, dpr: 1 },
  { n: '1366', w: 1366, h: 768, dpr: 1 },
  { n: '1366-125-proxy', w: 1093, h: 614, dpr: 1.25 },
  { n: '1366-150-proxy', w: 911, h: 512, dpr: 1.5 },
  { n: 'tablet', w: 768, h: 1024, dpr: 1 },
  { n: 'mobile', w: 375, h: 812, dpr: 1 },
  { n: 'narrow-mobile', w: 320, h: 640, dpr: 1 },
];

test('every standalone Extras card fully contains Customize and quantity controls across desktop scaling and touch widths', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(
    info.project.name !== 'desktop-browser-fallback',
    'This single test explicitly creates nine distinct desktop and touch browser contexts.',
  );
  test.setTimeout(180_000);
  const base = minimalConfiguration().snapshot;
  const product = base.products[0]!;
  const snapshot = {
    ...base,
    categories: [
      ...base.categories,
      { id: extraCategory, shopId: SHOP, name: 'Extras', sortOrder: 1, active: true },
    ],
    products: [
      product,
      ...names.map((name, i) => {
        const id = '40000000-0000-4000-8000-' + String(i + 100).padStart(12, '0');
        return {
          ...product,
          id,
          categoryId: extraCategory,
          name,
          description: '',
          family: null,
          imageKey: `00000000-0000-4000-8000-000000000001/${SHOP}/${id}/aa000000-0000-4000-8000-000000000001.png`,
          sortOrder: i,
          priceMinor: [
            6000, 3000, 2500, 2000, 3000, 1000, 1000, 1000, 1000, 1000, 2500, 1000, 2000, 2000,
            2000, 2000,
          ][i]!,
        };
      }),
    ],
  };
  const origin = JSON.parse(readFileSync('deployments/operations-public.json', 'utf8'))
    .projectUrl as string;
  const results: Array<unknown> = [];
  for (const profile of profiles) {
    const context = await browser.newContext({
      viewport: { width: profile.w, height: profile.h },
      deviceScaleFactor: profile.dpr,
      hasTouch: profile.w < 870,
      serviceWorkers: 'block',
    });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await page.route(`${origin}/storage/v1/object/public/catalog-product-images/**`, (route) =>
        route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" rx="8" fill="#37332e"/><circle cx="36" cy="36" r="22" fill="#a16b3a"/><circle cx="36" cy="36" r="16" fill="#dcae71"/></svg>',
        }),
      );
      await seedBrowserFallback(page, baseURL!);
      await page.evaluate(async (snapshot) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open('tux-operations-v2');
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('configurationSnapshots', 'readwrite');
          tx.objectStore('configurationSnapshots').put(snapshot);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      }, snapshot);
      await page.goto(baseURL!);
      await page.getByLabel('Enter PIN to Start Day').fill('1234');
      await page.getByRole('button', { name: 'Start Day' }).click();
      await page.waitForFunction(
        () =>
          document.querySelector('.welcome-action') !== null ||
          document.querySelector('[aria-label="Operations"]') !== null,
      );
      if (await page.locator('.welcome-action').isVisible())
        await page.locator('.welcome-action').click();
      await waitForActiveShell(page);
      await page.getByRole('button', { name: 'Extras', exact: true }).click();
      const cards = page.locator('.product-card:not(.menu-edit-product-card)');
      await expect(cards).toHaveCount(names.length);
      const first = cards.first();
      await expect
        .poll(() =>
          first
            .locator('img.product-image')
            .evaluate((node) => (node as HTMLImageElement).naturalWidth),
        )
        .toBe(72);
      const measurement = await cards.evaluateAll((items) =>
        items.map((card) => {
          const rect = card.getBoundingClientRect();
          const body = card.querySelector('.product-main')!.getBoundingClientRect();
          const footer = card.querySelector('.product-card-footer')!.getBoundingClientRect();
          const boxes = Array.from(
            card.querySelectorAll(
              '.product-card-footer button, .product-card-footer output, .product-extra-action span, .product-extra-action svg',
            ),
          ).map((node) => {
            const r = node.getBoundingClientRect();
            return {
              name: node.getAttribute('aria-label') ?? node.textContent,
              w: r.width,
              h: r.height,
              outside: Math.max(
                0,
                rect.left - r.left,
                rect.top - r.top,
                r.right - rect.right,
                r.bottom - rect.bottom,
                footer.left - r.left,
                r.right - footer.right,
                footer.top - r.top,
                r.bottom - footer.bottom,
              ),
            };
          });
          return {
            name: card.querySelector('.product-copy strong')!.textContent,
            card: rect.toJSON(),
            body: body.toJSON(),
            footer: footer.toJSON(),
            scrollHeight: card.scrollHeight,
            clientHeight: card.clientHeight,
            cardOverflow: Math.max(
              0,
              footer.bottom - rect.bottom,
              card.scrollHeight - card.clientHeight,
              card.scrollWidth - card.clientWidth,
              body.bottom - footer.top,
            ),
            boxes,
          };
        }),
      );
      results.push({ profile, measurement });
      await page.screenshot({ path: info.outputPath(profile.n + '.png'), animations: 'disabled' });
      writeFileSync(
        info.outputPath('extras-layout-geometry.json'),
        JSON.stringify(results, null, 2),
      );
      for (const card of measurement) {
        expect
          .soft(card.cardOverflow, `${profile.n}: ${card.name} card/footer clipping`)
          .toBeLessThanOrEqual(1);
        for (const box of card.boxes) {
          expect
            .soft(box.outside, `${profile.n}: ${card.name}: ${box.name} outside card`)
            .toBeLessThanOrEqual(1);
          expect.soft(box.w).toBeGreaterThan(0);
          expect.soft(box.h).toBeGreaterThan(0);
        }
      }
      // A clipped control can still have a positive DOM box. Verify it is
      // actually reachable by clicking a real physical center after scroll.
      if (
        measurement.every(
          (card) => card.cardOverflow <= 1 && card.boxes.every((b) => b.outside <= 1),
        )
      ) {
        const card = cards.last();
        const plus = card.getByRole('button', { name: 'Add one Cup Hot Sauce' });
        await plus.scrollIntoViewIfNeeded();
        // The quantity wrapper owns its 1px border; the inner button intentionally
        // meets that border. Check the complete wrapper and exact actionable center.
        await expect(card.locator('.product-quantity')).toBeInViewport({ ratio: 0.99 });
        expect(
          await plus.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
            );
          }),
        ).toBe(true);
        if (profile.w < 870) await plus.tap();
        else await plus.click();
        await expect(card.locator('output')).toHaveText('1');
        const minus = card.getByRole('button', { name: 'Remove one Cup Hot Sauce' });
        if (profile.w < 870) await minus.tap();
        else await minus.click();
        await expect(card.locator('output')).toHaveText('0');
        const customize = card.getByRole('button', { name: 'Customize', exact: true });
        if (profile.w < 870) await customize.tap();
        else await customize.click();
        await expect(page.getByRole('dialog', { name: 'Cup Hot Sauce' })).toBeVisible();
        await page
          .getByRole('dialog', { name: 'Cup Hot Sauce' })
          .getByRole('button', { name: 'Close' })
          .click();
      }
    } finally {
      await context.close();
    }
  }
  writeFileSync(info.outputPath('extras-layout-geometry.json'), JSON.stringify(results, null, 2));
});
