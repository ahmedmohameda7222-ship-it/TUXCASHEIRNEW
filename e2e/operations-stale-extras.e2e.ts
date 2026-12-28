import { expect, test, type Page } from '@playwright/test';
import { blockExternal } from './ui-redesign-visual-fixtures';
import {
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
  SHOP,
  PRODUCT,
} from './worker-system-color-test-helpers';

const modifierId = '82000000-0000-4000-8000-000000000001';
const modifierName = 'Fresh direct extra';
const modifier = {
  id: modifierId,
  shopId: SHOP,
  name: modifierName,
  priceMinor: 1500,
  active: true,
  sortOrder: 0,
  standaloneProductId: null,
};
const link = { shopId: SHOP, productId: PRODUCT, modifierId, maxQuantity: 4, sortOrder: 0 };

async function putConfig(page: Page, change: 'BASE' | 'UNLINK' | 'LIMIT') {
  const snapshot = {
    ...minimalConfiguration().snapshot,
    version: change === 'BASE' ? 1 : 2,
    modifiers: [modifier],
    productModifierLinks:
      change === 'UNLINK' ? [] : [{ ...link, maxQuantity: change === 'LIMIT' ? 1 : 4 }],
  };
  await page.evaluate(async (snapshot) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('tux-operations-v2');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('configurationSnapshots', 'readwrite');
        tx.objectStore('configurationSnapshots').put(snapshot);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, snapshot);
}
async function persisted(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('tux-operations-v2');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const tx = db.transaction(['orders', 'outboxEvents'], 'readonly');
      const read = (name: string) =>
        new Promise<Record<string, unknown>[]>((resolve, reject) => {
          const r = tx.objectStore(name).getAll();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
      const [orders, outbox] = await Promise.all([read('orders'), read('outboxEvents')]);
      return { orders, placements: outbox.filter((e) => e.eventType === 'ORDER_PLACED') };
    } finally {
      db.close();
    }
  });
}
for (const change of ['UNLINK', 'LIMIT'] as const) {
  test(
    'stale extra ' + change + ' requires explicit recovery with no invalid order',
    async ({ page, context, baseURL }, info) => {
      test.skip(info.project.name === 'touch-mobile-browser-fallback');
      await blockExternal(context);
      await seedBrowserFallback(page, baseURL!);
      await putConfig(page, 'BASE');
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
      const card = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
      await card.getByRole('button', { name: 'Extra', exact: true }).click();
      const customizer = page.getByRole('dialog', { name: 'Single Smashed Patty' });
      for (let i = 0; i < 4; i++)
        await customizer.getByRole('button', { name: 'Add one ' + modifierName }).click();
      await expect(
        customizer.getByRole('button', { name: 'Add one ' + modifierName }),
      ).toBeDisabled();
      await customizer.getByRole('button', { name: 'Add to order' }).click();
      await expect(customizer).toBeHidden();
      if (info.project.name !== 'desktop-browser-fallback')
        await page.getByRole('button', { name: /Review & pay/ }).click();
      const cart = page
        .getByRole('complementary', { name: 'Current order' })
        .filter({ visible: true });
      await expect(cart.getByText(modifierName, { exact: false })).toBeVisible();
      await cart.getByRole('button', { name: 'Cash', exact: true }).click();
      await cart.getByLabel('Cash received').fill('200');
      await cart.getByLabel('Cash received').blur();
      await putConfig(page, change);
      await cart.getByRole('button', { name: 'Place Order' }).click();
      await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
      expect((await persisted(page)).orders).toHaveLength(0);
      await cart.getByRole('button', { name: 'Place Order' }).click();
      await expect(cart.getByText(/edit the item to review its extras/i)).toBeVisible();
      expect((await persisted(page)).orders).toHaveLength(0);
      await cart.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(customizer.getByText(/available extras changed/i)).toBeVisible();
      await expect(customizer.getByRole('button', { name: 'Save item' })).toBeDisabled();
      await page.screenshot({ path: info.outputPath('stale-' + change + '.png') });
      if (change === 'UNLINK') {
        await customizer
          .getByRole('button', { name: 'Remove unavailable ' + modifierName })
          .click();
      } else {
        for (let i = 0; i < 3; i++)
          await customizer.getByRole('button', { name: 'Remove one ' + modifierName }).click();
      }
      await expect(customizer.getByRole('button', { name: 'Save item' })).toBeEnabled();
      await customizer.getByRole('button', { name: 'Save item' }).click();
      await expect(customizer).toBeHidden();
      await cart.getByRole('button', { name: 'Place Order' }).click();
      await expect.poll(async () => (await persisted(page)).orders.length).toBe(1);
      const facts = await persisted(page);
      expect(facts.placements).toHaveLength(1);
      expect(facts.orders[0]).toMatchObject({
        posOrderNumber: 1,
        totalMinor: change === 'UNLINK' ? 12000 : 13500,
        items: [{ modifiers: change === 'UNLINK' ? [] : [{ modifierId, quantity: 1 }] }],
      });
    },
  );
}
