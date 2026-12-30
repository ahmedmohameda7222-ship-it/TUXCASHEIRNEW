import { expect, test } from '@playwright/test';
import { blockExternal, setupOperations } from './ui-redesign-visual-fixtures';
import {
  seedBrowserFallback,
  waitForActiveShell,
  setWorkerAppearance,
} from './worker-system-color-test-helpers';

// A reduced CSS viewport + DPR represents 1366x768 desktop scaling without
// claiming real Windows display scaling or physical hardware validation.
for (const profile of [
  { name: '1366-native', w: 1366, h: 768, dpr: 1 },
  { name: '1366-125-proxy', w: 1093, h: 614, dpr: 1.25 },
  { name: '1366-150-proxy', w: 911, h: 512, dpr: 1.5 },
])
  for (const theme of ['Light', 'Dark'] as const)
    test(`cashier action stays visible ${profile.name} ${theme}`, async ({
      browser,
      baseURL,
    }, info) => {
      if (!baseURL) throw Error('Local fixture origin required');
      const context = await browser.newContext({
        viewport: { width: profile.w, height: profile.h },
        deviceScaleFactor: profile.dpr,
        serviceWorkers: 'block',
      });
      await blockExternal(context);
      const page = await context.newPage();
      try {
        await setupOperations(page, baseURL);
        await setWorkerAppearance(page, 'Demo Worker One', theme);
        await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
        await page
          .getByRole('button', { name: /Add one Double TUX Extra Cheese Family Burger/ })
          .click();
        const cart = page
          .getByRole('complementary', { name: 'Current order' })
          .filter({ visible: true });
        const action = cart.getByRole('button', { name: 'Place Order', exact: true });
        await page.screenshot({
          path: info.outputPath('current-order.png'),
          animations: 'disabled',
        });
        const geometry = await action.evaluate((el) => ({
          rect: el.getBoundingClientRect().toJSON(),
          viewport: { width: innerWidth, height: innerHeight },
          documentScroll: document.documentElement.scrollHeight,
          workspace: document.querySelector('.orders-workspace')?.getBoundingClientRect().toJSON(),
        }));
        const cards = await page
          .locator('.product-card:not(.menu-edit-product-card)')
          .evaluateAll((cards) =>
            cards.map((card) => ({
              top: card.getBoundingClientRect().top,
              footer: card.querySelector('.product-card-footer')!.getBoundingClientRect().bottom,
            })),
          );
        for (const [index, card] of cards.entries())
          for (const neighbor of cards.slice(index + 1))
            if (Math.abs(card.top - neighbor.top) <= 1)
              expect.soft(Math.abs(card.footer - neighbor.footer)).toBeLessThanOrEqual(1);
        console.log(
          'CASHIER_VIEWPORT',
          profile.name,
          theme,
          JSON.stringify({ ...geometry, cards }),
        );
        expect.soft(geometry.rect.bottom).toBeLessThanOrEqual(profile.h + 1);
        expect.soft(geometry.documentScroll).toBeLessThanOrEqual(profile.h + 1);
        await cart.getByRole('button', { name: 'Split payment', exact: true }).click();
        await cart.getByLabel('Amount A').fill('120');
        await cart.getByLabel('Amount A').blur();
        await expect(cart.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
        await expect(cart.getByRole('button', { name: 'Instapay', exact: true })).toBeVisible();
        await page.screenshot({
          path: info.outputPath('split-payment.png'),
          animations: 'disabled',
        });
        await expect.soft(action).toBeInViewport({ ratio: 0.99 });
        for (const label of ['Amount A', 'Amount B']) {
          const field = cart.getByLabel(label, { exact: true });
          await field.scrollIntoViewIfNeeded();
          await expect(field).toBeInViewport({ ratio: 0.99 });
          const box = (await field.boundingBox())!;
          const summary = (await cart.locator('.cart-totals').boundingBox())!;
          expect(box.y + box.height).toBeLessThanOrEqual(summary.y + 1);
          await expect.soft(action).toBeInViewport({ ratio: 0.99 });
          const hit = await field.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
          });
          expect(hit).toBe(true);
        }
        await page.screenshot({
          path: info.outputPath('split-payment-fields-reachable.png'),
          animations: 'disabled',
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true);
      } finally {
        await context.close();
      }
    });

for (const width of [320, 390, 1366])
  test(`PIN and worker settings visual ${width}`, async ({ browser, baseURL }, info) => {
    if (!baseURL) throw Error('Local fixture origin required');
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : width === 390 ? 844 : 768 },
      hasTouch: width < 500,
      serviceWorkers: 'block',
    });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await seedBrowserFallback(page, baseURL);
      await page.goto(baseURL);
      await expect(page.getByText('No active Business Day')).toBeVisible();
      await page.screenshot({ path: info.outputPath('pin.png'), animations: 'disabled' });
      await page.getByLabel('Enter PIN to Start Day').fill('1234');
      await page.getByRole('button', { name: 'Start Day' }).click();
      await page.waitForFunction(
        () =>
          document.querySelector('.welcome-action') !== null ||
          document.querySelector('[aria-label="Operations"]') !== null,
      );
      if (await page.locator('.welcome-action').isVisible()) {
        await page.screenshot({ path: info.outputPath('welcome.png'), animations: 'disabled' });
        await page.locator('.welcome-action').click();
      }
      await waitForActiveShell(page);
      await page.getByRole('button', { name: /Demo Worker One/ }).click();
      await expect(page.getByRole('menu')).toBeVisible();
      await page.screenshot({
        path: info.outputPath('worker-settings.png'),
        animations: 'disabled',
      });
      await page.getByRole('menuitem', { name: 'Switch / Sign in worker' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.screenshot({ path: info.outputPath('switch-worker.png'), animations: 'disabled' });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
    } finally {
      await context.close();
    }
  });
