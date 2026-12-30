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

async function putConfig(
  page: Page,
  change: 'BASE' | 'UNLINK' | 'LIMIT' | 'PRICE' | 'INGREDIENT_BASE' | 'INGREDIENT_REMOVED',
) {
  const snapshot = {
    ...minimalConfiguration().snapshot,
    version: change === 'BASE' || change === 'INGREDIENT_BASE' ? 1 : 2,
    products: minimalConfiguration().snapshot.products.map((product) => ({
      ...product,
      removableIngredients:
        change === 'INGREDIENT_BASE'
          ? [{ id: '82000000-0000-4000-8000-000000000011', label: 'Onion', inventoryItemId: null }]
          : [],
    })),
    modifiers: [{ ...modifier, priceMinor: change === 'PRICE' ? 2000 : modifier.priceMinor }],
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
      const tx = db.transaction(['orders', 'outboxEvents', 'inventoryMovements'], 'readonly');
      const read = (name: string) =>
        new Promise<Record<string, unknown>[]>((resolve, reject) => {
          const r = tx.objectStore(name).getAll();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
      const [orders, outbox, movements] = await Promise.all([
        read('orders'),
        read('outboxEvents'),
        read('inventoryMovements'),
      ]);
      return {
        orders,
        movements,
        placements: outbox.filter((e) => e.eventType === 'ORDER_PLACED'),
      };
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
      await card.getByRole('button', { name: 'Customize', exact: true }).click();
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
      await cart.getByRole('button', { name: 'Customize', exact: true }).click();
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

test('changed extra price is disclosed and only accepted by saving a reviewed line', async ({
  page,
  context,
  baseURL,
}, info) => {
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
  await page
    .locator('.product-card')
    .filter({ hasText: 'Single Smashed Patty' })
    .getByRole('button', { name: 'Customize', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Single Smashed Patty' });
  for (let i = 0; i < 4; i++)
    await dialog.getByRole('button', { name: 'Add one ' + modifierName }).click();
  await dialog.getByRole('button', { name: 'Add to order' }).click();
  await expect(dialog).toBeHidden();
  if (info.project.name !== 'desktop-browser-fallback')
    await page.getByRole('button', { name: /Review & pay/ }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  const line = cart.locator('.cart-line');
  await expect(line).toContainText('180.00');
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await putConfig(page, 'PRICE');
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
  expect((await persisted(page)).orders).toHaveLength(0);
  await expect(line).toContainText('180.00');
  const customize = line.getByRole('button', { name: 'Customize', exact: true });
  await customize.click();
  await expect(
    dialog.getByRole('status').filter({ hasText: 'Extra prices changed.' }),
  ).toBeVisible();
  await expect(dialog.locator('.customizer-price-preview')).toContainText('200.00');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(line).toContainText('180.00');
  await customize.click();
  await expect(
    dialog.getByRole('status').filter({ hasText: 'Extra prices changed.' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await expect(dialog).toBeHidden();
  await expect(line).toContainText('200.00');
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect.poll(async () => (await persisted(page)).orders.length).toBe(1);
  expect((await persisted(page)).orders[0]).toMatchObject({
    totalMinor: 20000,
    items: [{ modifiers: [{ modifierId, unitPriceMinor: 2000, quantity: 4 }] }],
  });
});

test('stale ingredient removal blocks Save and placement until explicitly cleared', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.skip(info.project.name === 'touch-mobile-browser-fallback');
  await blockExternal(context);
  await seedBrowserFallback(page, baseURL!);
  await putConfig(page, 'INGREDIENT_BASE');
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
  await page
    .locator('.product-card')
    .filter({ hasText: 'Single Smashed Patty' })
    .getByRole('button', { name: 'Customize', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Single Smashed Patty' });
  await dialog.getByRole('checkbox', { name: 'Without Onion' }).check();
  await dialog.getByRole('button', { name: 'Add to order' }).click();
  await expect(dialog).toBeHidden();
  if (info.project.name !== 'desktop-browser-fallback')
    await page.getByRole('button', { name: /Review & pay/ }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await expect(cart.locator('.ingredient-without')).toContainText('Without Onion');
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await putConfig(page, 'INGREDIENT_REMOVED');
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/ingredient choices changed/i)).toBeVisible();
  expect(await persisted(page)).toMatchObject({ orders: [], placements: [], movements: [] });
  await cart.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Ingredient choices changed');
  const save = dialog.getByRole('button', { name: 'Save item' });
  await expect(save).toBeDisabled();
  await expect(dialog.locator('.customizer-price-preview')).toContainText('—');
  expect(await persisted(page)).toMatchObject({ orders: [], placements: [], movements: [] });
  await dialog.getByRole('button', { name: 'Clear unavailable choices' }).click();
  await expect(save).toBeEnabled();
  await expect(dialog.locator('.customizer-price-preview')).toContainText('120.00');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(cart.locator('.ingredient-without')).toHaveCount(0);
  expect(await persisted(page)).toMatchObject({ orders: [], placements: [], movements: [] });
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect.poll(async () => (await persisted(page)).orders.length).toBe(1);
  const final = (await persisted(page)).orders[0]!;
  expect(final).toMatchObject({
    totalMinor: 12000,
    items: [{ productId: PRODUCT, quantity: 1, modifiers: [] }],
  });
  expect(
    (final.items as { removedIngredients?: unknown[] }[])[0]?.removedIngredients ?? [],
  ).toEqual([]);
});
