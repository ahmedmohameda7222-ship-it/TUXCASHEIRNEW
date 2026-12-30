import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const comboId = '67318a26-759b-5f8e-be0a-2ab3e75b0714';
const journalKey = 'tux:menu:pending-online-order-attempt:v1';
async function add(page: Page, id = productId) {
  await page.locator(`[data-product="${id}"]`).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Add ·/ })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function bag(page: Page) {
  await page.getByRole('button', { name: /^(Cart|View bag)$/ }).click();
  return page.getByRole('dialog', { name: 'Your bag', exact: true });
}

test('two actual tabs adopt each others durable cart changes and cannot overwrite them', async ({
  context,
  page,
}) => {
  await context.route(`${catalogUrl}**`, (route) => route.fulfill({ json: catalog }));
  await page.goto('/menu');
  const second = await context.newPage();
  await second.goto('/menu');
  await add(page);
  await add(second);
  const firstBag = await bag(page);
  await expect(firstBag.locator('.v14-cart-stepper span')).toHaveText('2');
  await firstBag.getByRole('button', { name: /Increase quantity/ }).click();
  const secondBag = await bag(second);
  await expect(secondBag.locator('.v14-cart-stepper span')).toHaveText('3');
  await secondBag.getByRole('button', { name: /Decrease quantity/ }).click();
  await expect(firstBag.locator('.v14-cart-stepper span')).toHaveText('2');
  // Dispatch multiple synchronous clicks from each tab before React can
  // produce a new quantity render; both deltas must survive.
  await Promise.all([
    firstBag
      .getByRole('button', { name: /Increase quantity/ })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
        button.click();
      }),
    secondBag
      .getByRole('button', { name: /Increase quantity/ })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      }),
  ]);
  await expect(firstBag.locator('.v14-cart-stepper span')).toHaveText('7');
  await expect(secondBag.locator('.v14-cart-stepper span')).toHaveText('7');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tux-cart')!)[0].quantity)).toBe(
    7,
  );
});

test('legacy oversized cart is repairable, no new oversized cart can be submitted', async ({
  page,
}) => {
  const product = catalog.products.find((p) => p.id === productId)!;
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: catalog }));
  await page.addInitScript(
    ({ id, name }) =>
      localStorage.setItem('tux-cart', JSON.stringify([{ id, name, price: 180, quantity: 101 }])),
    { id: product.id, name: product.name },
  );
  await page.goto('/menu');
  const drawer = await bag(page);
  await expect(
    drawer.getByText('Your bag can contain up to 50 product lines', { exact: false }),
  ).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  await drawer.getByRole('button', { name: /Decrease quantity/ }).click();
  await expect(drawer.locator('.v14-cart-stepper span')).toHaveText('100');
  await expect(drawer.getByRole('button', { name: /Increase quantity/ })).toBeDisabled();
  await expect(drawer.getByRole('button', { name: /^Checkout ·/ })).toBeEnabled();
});

test('a malformed checkout journal blocks sending until explicit status-verified recovery', async ({
  page,
}) => {
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: catalog }));
  let sends = 0;
  await page.route(`${ordersUrl}**`, (route) => {
    sends++;
    return route.abort();
  });
  await page.addInitScript((key) => localStorage.setItem(key, '{corrupt'), journalKey);
  await page.goto('/menu');
  await add(page);
  const drawer = await bag(page);
  await expect(
    drawer.getByText('Your previous checkout could not be restored', { exact: false }),
  ).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Retry previous order' })).toBeDisabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), journalKey)).toBe('{corrupt');
  expect(sends).toBe(0);
  page.once('dialog', (dialog) => dialog.accept());
  await drawer.getByRole('button', { name: 'Clear previous attempt' }).click();
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), journalKey)).toBeNull();
});

test('two identical combos can be assigned distinct beverages', async ({ page }) => {
  const beverages = catalog.products.filter((p) => ['water', 'vcola'].includes(p.slug));
  expect(beverages.length).toBe(2);
  await page.route(`${catalogUrl}**`, (route) =>
    route.fulfill({
      json: {
        ...catalog,
        products: catalog.products.map((p) =>
          p.id === comboId
            ? { ...p, priceMinor: 25000, soldOut: false }
            : p.slug === 'vcola'
              ? { ...p, priceMinor: 1500, soldOut: false }
              : p,
        ),
        comboBeverageOptions: beverages.map((beverage, i) => ({
          comboProductId: comboId,
          beverageProductId: beverage.id,
          sortOrder: i,
        })),
      },
    }),
  );
  await page.goto('/menu');
  await add(page, comboId);
  await add(page, comboId);
  const drawer = await bag(page);
  await drawer.getByRole('button', { name: 'Choose a different beverage for one combo' }).click();
  const selects = drawer.getByRole('combobox', { name: 'Single Double beverage' });
  await expect(selects).toHaveCount(2);
  await selects.nth(0).selectOption(beverages[0]!.id);
  await selects.nth(1).selectOption(beverages[1]!.id);
  await expect(drawer.getByRole('button', { name: 'Checkout · EGP 500' })).toBeEnabled();
});

test('catalog refresh cannot replay an already consumed legacy product hash over a user search', async ({
  page,
}) => {
  let reads = 0;
  await page.route(`${catalogUrl}**`, (route) => {
    reads++;
    return route.fulfill({ json: { ...catalog, revision: String(reads).padStart(64, '0') } });
  });
  await page.goto('/menu#order-product-' + productId);
  await expect(page.locator('[data-product="' + productId + '"]')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search menu' }).fill('fries');
  await page.waitForTimeout(600); // after the intentional refresh wake debounce
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(page.getByRole('searchbox', { name: 'Search menu' })).toHaveValue('fries');
});

test('sticky mobile bag identifies a stale removed ingredient after catalog refresh', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let changed = false;
  const ingredient = '82000000-0000-4000-8000-000000000011';
  await page.route(`${catalogUrl}**`, (route) =>
    route.fulfill({
      json: {
        ...catalog,
        revision: changed ? 'f'.repeat(64) : catalog.revision,
        products: catalog.products.map((p) =>
          p.id === productId
            ? { ...p, removableIngredients: changed ? [] : [{ id: ingredient, label: 'Onion' }] }
            : p,
        ),
      },
    }),
  );
  await page.goto('/menu');
  await page.locator(`[data-product="${productId}"]`).click();
  await page.getByRole('checkbox', { name: 'Without Onion' }).check();
  await page.getByRole('button', { name: /^Add ·/ }).click();
  const bar = page.getByRole('button', { name: 'View bag' });
  await expect(bar).toContainText('EGP 180');
  changed = true;
  await page.waitForTimeout(600);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(bar).toContainText('Price unavailable');
});
