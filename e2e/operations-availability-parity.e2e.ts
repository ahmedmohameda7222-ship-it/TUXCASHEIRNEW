import { expect, test, type Page } from '@playwright/test';
import { blockExternal } from './ui-redesign-visual-fixtures';
import {
  CATEGORY,
  minimalConfiguration,
  PRODUCT,
  seedBrowserFallback,
  SHOP,
  waitForActiveShell,
} from './worker-system-color-test-helpers';

const hiddenCategory = '30000000-0000-4000-8000-000000000022';
const hiddenProduct = '40000000-0000-4000-8000-000000000022';
const extraProduct = '40000000-0000-4000-8000-000000000023';
const extra = '50000000-0000-4000-8000-000000000022';

async function putConfig(
  page: Page,
  version: number,
  soldOut: boolean,
  combo = false,
  priceMinor = 12000,
) {
  const base = minimalConfiguration().snapshot;
  const snapshot = {
    ...base,
    version,
    categories: [
      ...base.categories,
      { id: hiddenCategory, shopId: SHOP, name: 'Hidden section', sortOrder: 1, active: false },
    ],
    products: [
      ...base.products.map((product) => ({ ...product, isCombo: combo, priceMinor })),
      {
        ...base.products[0]!,
        id: hiddenProduct,
        categoryId: combo ? CATEGORY : hiddenCategory,
        name: combo ? 'Alternative drink' : 'Unavailable hidden burger',
        sortOrder: 1,
      },
      {
        ...base.products[0]!,
        id: extraProduct,
        categoryId: CATEGORY,
        name: 'Extra cheese product',
        priceMinor: 1500,
        sortOrder: 2,
        soldOut,
      },
    ],
    comboBeverageOptions: combo
      ? [
          { shopId: SHOP, comboProductId: PRODUCT, beverageProductId: extraProduct, sortOrder: 0 },
          { shopId: SHOP, comboProductId: PRODUCT, beverageProductId: hiddenProduct, sortOrder: 1 },
        ]
      : [],
    modifiers: [
      {
        id: extra,
        shopId: SHOP,
        name: 'Cheese addon',
        priceMinor: 1500,
        active: true,
        sortOrder: 0,
        standaloneProductId: extraProduct,
      },
    ],
    productModifierLinks: [
      { shopId: SHOP, productId: PRODUCT, modifierId: extra, maxQuantity: 3, sortOrder: 0 },
    ],
  };
  await page.evaluate(async (data) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tux-operations-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('configurationSnapshots', 'readwrite');
        tx.objectStore('configurationSnapshots').put(data);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, snapshot);
}

async function orderCount(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('tux-operations-v2');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        const r = db.transaction('orders', 'readonly').objectStore('orders').count();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  });
}

test('disabled categories cannot reappear in POS search and sold-out linked extra is blocked from a stale draft', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  await blockExternal(context);
  await seedBrowserFallback(page, baseURL!);
  await putConfig(page, 1, false);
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
  await page.getByRole('button', { name: 'Search menu' }).click();
  const search = page.getByRole('searchbox', { name: 'Search menu' });
  await search.fill('Unavailable hidden burger');
  await expect(
    page.locator('.product-card').filter({ hasText: 'Unavailable hidden burger' }),
  ).toHaveCount(0);
  await search.fill('');
  const card = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
  await card.getByRole('button', { name: 'Customize', exact: true }).click();
  const customizer = page.getByRole('dialog', { name: 'Single Smashed Patty' });
  await customizer.getByRole('button', { name: 'Add one Cheese addon' }).click();
  await customizer.getByRole('button', { name: 'Add to order' }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await putConfig(page, 2, true);
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/edit the item to review its extras/i)).toBeVisible();
  expect(await orderCount(page)).toBe(0);
  await cart.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(customizer.getByRole('button', { name: 'Add one Cheese addon' })).toHaveCount(0);
  await customizer.getByRole('button', { name: 'Remove unavailable Cheese addon' }).click();
  await customizer.getByRole('button', { name: 'Save item' }).click();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect.poll(() => orderCount(page)).toBe(1);
});

test('stale combo drink must be visibly replaced before saving', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  page.setDefaultTimeout(10_000);
  await blockExternal(context);
  await seedBrowserFallback(page, baseURL!);
  await putConfig(page, 1, false, true);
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
  const customizer = page.locator('.product-customizer');
  await customizer.getByRole('combobox', { name: 'Drink', exact: true }).selectOption(extraProduct);
  await customizer.getByRole('button', { name: 'Add to order' }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await putConfig(page, 2, true, true);
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/unavailable included beverage/i)).toBeVisible();
  expect(await orderCount(page)).toBe(0);
  await cart.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(customizer.getByRole('combobox', { name: 'Drink', exact: true })).toHaveValue('');
  await expect(customizer.getByRole('button', { name: 'Save item' })).toBeDisabled();
  await expect(customizer.getByText(/included drink is no longer available/i)).toBeVisible();
  await customizer
    .getByRole('combobox', { name: 'Drink', exact: true })
    .selectOption(hiddenProduct);
  await expect(customizer.getByRole('button', { name: 'Save item' })).toBeEnabled();
  await customizer.getByRole('button', { name: 'Save item' }).click();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect.poll(() => orderCount(page)).toBe(1);
});

test('POS cart remains recoverable if valid individual prices overflow the total', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  page.setDefaultTimeout(10_000);
  await blockExternal(context);
  await seedBrowserFallback(page, baseURL!);
  await putConfig(page, 1, false, false, 6_000_000_000_000_000);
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
  await card.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  await card.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await expect(cart).toBeVisible();
  await expect(cart.getByRole('button', { name: 'Place Order' })).toBeDisabled();
  await expect(cart.getByText(/order total could not be calculated/i)).toBeVisible();
  expect(await orderCount(page)).toBe(0);
  await cart.getByRole('button', { name: 'Clear' }).click();
  await page.getByRole('button', { name: 'Clear order', exact: true }).click();
  await expect(cart.getByText('Your order is empty.')).toBeVisible();
});
