import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const comboId = '67318a26-759b-5f8e-be0a-2ab3e75b0714';
const pattyModifier = '38a45d7f-d542-3b88-1467-6a323df5bad8';
const onionId = '82000000-0000-4000-8000-000000000011';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';

async function fixture(page: Page, response: () => unknown = () => catalog) {
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: response() }));
}
async function add(page: Page, id = productId) {
  await page.locator(`[data-product="${id}"]`).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Add ·/ })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function openBag(page: Page) {
  await page
    .getByRole('button', {
      name: (page.viewportSize()?.width ?? 1440) > 900 ? 'Cart' : 'View bag',
      exact: true,
    })
    .click();
  return page.getByRole('dialog', { name: 'Your bag', exact: true });
}
async function readCart(page: Page) {
  return JSON.parse(
    (await page.evaluate(() => localStorage.getItem('tux-cart'))) ?? '[]',
  ) as Array<{
    id: string;
    quantity: number;
    extras?: { id: string }[];
    removedIngredients?: { id: string }[];
  }>;
}

test('editing a combo retains selected beverage and updates the same line and amount', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const beverage = catalog.products.find((p) => p.slug === 'water')!;
  await fixture(page, () => ({
    ...catalog,
    products: catalog.products.map((p) =>
      p.id === comboId ? { ...p, priceMinor: 25000, soldOut: false } : p,
    ),
    comboBeverageOptions: [
      { comboProductId: comboId, beverageProductId: beverage.id, sortOrder: 0 },
    ],
  }));
  await page.goto('/menu');
  await add(page, comboId);
  const bag = await openBag(page);
  await bag.getByRole('combobox', { name: 'Single Double beverage' }).selectOption(beverage.id);
  const original = await readCart(page);
  await bag.getByRole('button', { name: 'Edit product', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Single Double' });
  await edit.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
  await edit.getByRole('button', { name: 'Increase quantity' }).click();
  await edit.getByRole('button', { name: 'Update product · EGP 620', exact: true }).click();
  await expect(bag.getByRole('combobox', { name: 'Single Double beverage' })).toHaveValue(
    beverage.id,
  );
  await expect(bag.locator('.v14-cart-line')).toHaveCount(1);
  await expect(bag.getByRole('button', { name: 'Checkout · EGP 620', exact: true })).toBeEnabled();
  const updated = await readCart(page);
  expect(updated[0]?.id).toBe(original[0]?.id);
  expect(updated[0]?.quantity).toBe(2);
});

test('stale extra and ingredient cannot be silently removed from an edited line', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const initial = {
    ...catalog,
    products: catalog.products.map((p) =>
      p.id === productId ? { ...p, removableIngredients: [{ id: onionId, label: 'Onion' }] } : p,
    ),
  };
  let updated = false;
  await fixture(page, () =>
    updated
      ? {
          ...catalog,
          revision: 'b'.repeat(64),
          productModifierLinks: catalog.productModifierLinks.filter(
            (x) => x.productId !== productId || x.modifierId !== pattyModifier,
          ),
        }
      : initial,
  );
  await page.goto('/menu', { waitUntil: 'networkidle' });
  await page.locator(`[data-product="${productId}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('checkbox', { name: 'Without Onion' }).check();
  await detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await expect(detail).toHaveCount(0);
  const original = await readCart(page);
  const bag = await openBag(page);
  await bag.getByRole('button', { name: 'Edit product', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit TUXIFY Double' });
  await expect(edit.getByRole('checkbox', { name: 'Without Onion' })).toBeChecked();
  updated = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(edit.getByText('Extra choices changed.', { exact: false })).toBeVisible();
  await expect(edit.getByText('Ingredient choices changed.', { exact: false })).toBeVisible();
  await expect(edit.getByRole('button', { name: /^Update product/ })).toBeDisabled();
  expect(await readCart(page)).toEqual(original);
  await edit.getByRole('button', { name: 'Remove unavailable choices' }).click();
  await expect(edit.getByRole('button', { name: 'Update product · EGP 180' })).toBeEnabled();
  await edit.screenshot({ path: info.outputPath('explicit-stale-recovery.png') });
  await edit.getByRole('button', { name: 'Update product · EGP 180' }).click();
  await expect(bag.getByRole('button', { name: 'Checkout · EGP 180' })).toBeEnabled();
  const persisted = await readCart(page);
  expect(persisted[0]?.id).toBe(original[0]?.id);
  expect(persisted[0]?.removedIngredients ?? []).toEqual([]);
  expect(persisted[0]?.extras ?? []).toEqual([]);
});

test('unresolved checkout prevents Bag editing and preserves its original journal', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await fixture(page);
  await page.route(`${ordersUrl}**`, (route) => route.abort());
  await page.goto('/menu');
  await add(page);
  const bag = await openBag(page);
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(checkout.getByRole('button', { name: 'Retry previous order' })).toBeVisible();
  const recovery = checkout.getByRole('region', { name: 'Previous checkout recovery' });
  await expect(recovery.getByRole('button', { name: 'Retry previous order' })).toHaveClass(
    'v14-cart-primary',
  );
  await expect(recovery.getByRole('button', { name: 'Clear previous attempt' })).toHaveClass(
    'v14-cart-recovery-clear',
  );
  await expect(recovery.getByRole('alert')).toHaveCount(1);
  await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toHaveClass(
    /v14-cart-outline/,
  );
  await page.screenshot({ path: info.outputPath('checkout-recovery-hierarchy.png') });
  const journal = await page.evaluate(() =>
    localStorage.getItem('tux:menu:pending-online-order-attempt:v1'),
  );
  const cart = await readCart(page);
  expect(journal).not.toBeNull();
  await checkout.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(bag.getByRole('button', { name: 'Edit product', exact: true })).toBeDisabled();
  await expect(bag.getByRole('button', { name: 'Clear bag', exact: true })).toHaveCount(0);
  await expect(bag.getByRole('button', { name: 'Clear previous attempt' })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('bag-recovery-hierarchy.png') });
  await bag.getByRole('button', { name: 'Close cart' }).click();
  await page
    .getByRole('complementary', { name: 'Your bag' })
    .getByRole('button', { name: 'Edit product' })
    .click();
  await expect(
    bag.getByText('Review or recover your previous checkout before editing products.'),
  ).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Edit TUXIFY Double' })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
  ).toBe(journal);
  expect(await readCart(page)).toEqual(cart);
});

test('an edit does not overwrite a newer cart written by another tab', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto('/menu');
  await add(page);
  const bag = await openBag(page);
  await bag.getByRole('button', { name: 'Edit product' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit TUXIFY Double' });
  await edit.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
  const other = await context.newPage();
  await fixture(other);
  await other.goto('/menu');
  await add(other);
  const updated = await readCart(other);
  expect(updated[0]?.quantity).toBe(2);
  await edit.getByRole('button', { name: 'Update product · EGP 240' }).click();
  await expect(
    edit.getByText('Your bag changed. Close this editor and review your bag again.'),
  ).toBeVisible();
  expect(await readCart(other)).toEqual(updated);
  await edit.getByRole('button', { name: 'Close dialog' }).click();
  await other.close();
});
