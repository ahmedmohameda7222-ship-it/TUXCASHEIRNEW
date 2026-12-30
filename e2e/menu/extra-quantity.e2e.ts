import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';
const product = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const patty = '38a45d7f-d542-3b88-1467-6a323df5bad8';
const direct = '82000000-0000-4000-8000-000000000001';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
test('all extras have quantity steppers; published max, cart reload/edit and canonical wire quantities', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let max = 1;
  let submitted: unknown;
  await page.route(/^https:\/\//, (r) => r.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (r) =>
    r.fulfill({
      headers: cors,
      json: {
        ...catalog,
        revision: String(max).repeat(64),
        modifiers: [
          ...catalog.modifiers,
          {
            id: direct,
            name: 'QA direct sauce',
            priceMinor: 1500,
            standaloneProductId: null,
            active: true,
            sortOrder: 99,
          },
        ],
        productModifierLinks: [
          ...catalog.productModifierLinks.map((l) =>
            l.productId === product && l.modifierId === patty ? { ...l, maxQuantity: max } : l,
          ),
          { productId: product, modifierId: direct, maxQuantity: 1, sortOrder: 99 },
        ],
      },
    }),
  );
  await page.route('https://orders.test/functions/v1/order-intake**', (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    submitted = r.request().postDataJSON();
    return r.fulfill({
      status: 202,
      headers: cors,
      json: {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000001',
        status: 'PENDING',
        orderNumber: 'ON-42',
        trackingToken: 'a'.repeat(64),
      },
    });
  });
  const open = async () => {
    await page.goto('/menu');
    await page.locator(`[data-product="${product}"]`).click();
    return page.getByRole('dialog', { name: 'TUXIFY Double' });
  };
  let detail = await open();
  const plus = () => detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' });
  const minus = () => detail.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' });
  await expect(plus()).toBeVisible({ timeout: 2000 });
  await expect(minus()).toBeDisabled();
  await plus().click();
  await expect(plus()).toBeDisabled();
  await minus().click();
  await expect(plus()).toBeEnabled();
  await detail.getByRole('button', { name: 'Close dialog' }).click();
  max = 3;
  detail = await open();
  await plus().click();
  await plus().click();
  await plus().click();
  await expect(plus()).toBeDisabled();
  await detail.getByRole('button', { name: 'Increase QA direct sauce quantity' }).click();
  await expect(
    detail.getByRole('button', { name: 'Increase QA direct sauce quantity' }),
  ).toBeDisabled();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await expect(detail).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByText(/3 × Extra Smashed Patty/)).toBeVisible();
  await bag.getByRole('button', { name: 'Edit product' }).click();
  detail = page.getByRole('dialog', { name: 'Edit TUXIFY Double' });
  await expect(plus()).toBeDisabled();
  await minus().click();
  await expect(plus()).toBeEnabled();
  await detail.getByRole('button', { name: /^Update product ·/ }).click();
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01000000000');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  await expect
    .poll(() => submitted)
    .toMatchObject({
      items: [
        {
          productId: product,
          quantity: 1,
          addonProductIds: [],
          modifierSelections: expect.arrayContaining([
            { modifierId: patty, quantity: 2 },
            { modifierId: direct, quantity: 1 },
          ]),
        },
      ],
      quotedTotalMinor: 31500,
    });
});

test('distinct extra quantities never merge, equal selections merge, reduced published limit blocks checkout until corrected', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 664 });
  let max = 3;
  await page.route(/^https:\/\//, (r) => r.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (r) =>
    r.fulfill({
      headers: cors,
      json: {
        ...catalog,
        revision: String(max).repeat(64),
        productModifierLinks: catalog.productModifierLinks.map((l) =>
          l.productId === product && l.modifierId === patty ? { ...l, maxQuantity: max } : l,
        ),
      },
    }),
  );
  let posts = 0;
  await page.route('https://orders.test/functions/v1/order-intake**', (r) => {
    if (r.request().method() === 'POST') posts++;
    return r.abort();
  });
  await page.goto('/menu');
  const add = async (count: number) => {
    await page.locator(`[data-product="${product}"]`).click();
    const modal = page.getByRole('dialog', { name: 'TUXIFY Double' });
    const plus = modal.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' });
    for (let i = 0; i < count; i++) await plus.click();
    const row = plus.locator('xpath=../..');
    const box = await row.boundingBox(),
      control = await plus.boundingBox();
    expect(control?.width).toBeGreaterThanOrEqual(44);
    expect(control?.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    await modal.getByRole('button', { name: /^Add ·/ }).click();
    await expect(modal).toHaveCount(0);
  };
  await add(2);
  await add(3);
  await add(2);
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('tux-cart') ?? '[]'));
  await expect.poll(read).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        quantity: 2,
        extras: [expect.objectContaining({ quantity: 2 })],
      }),
      expect.objectContaining({
        quantity: 1,
        extras: [expect.objectContaining({ quantity: 3 })],
      }),
    ]),
  );
  expect(await read()).toHaveLength(2);
  const old = await read();
  // Version 1 saved extras with no quantity still mean one, not zero.
  old[0].extras[0].quantity = undefined;
  await page.evaluate((value) => localStorage.setItem('tux-cart', JSON.stringify(value)), old);
  max = 1;
  await page.reload();
  await expect(page.getByRole('button', { name: 'View bag' })).toContainText('Price unavailable');
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByRole('button', { name: /^Checkout/ })).toBeDisabled();
  const stale = bag.locator('.v14-cart-line').filter({ hasText: '3 × Extra Smashed Patty' });
  await stale.getByRole('button', { name: 'Edit product' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit TUXIFY Double' });
  await expect(edit.getByRole('alert')).toContainText('Extra choices changed.');
  await expect(
    edit.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }),
  ).toBeDisabled();
  const minus = edit.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' });
  await minus.click();
  await minus.click();
  await expect(edit.getByRole('button', { name: /^Update product/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('quantity-recovery-320.png') });
  await edit.getByRole('button', { name: /^Update product/ }).click();
  await expect(bag.getByRole('button', { name: /^Checkout/ })).toBeEnabled();
  expect(posts).toBe(0);
});

test('unrepresentable Admin-configured order total is blocked without page crash', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const priceMinor = 8_000_000_000_000_000;
  await page.route(/^https:\/\//, (r) => r.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (r) =>
    r.fulfill({
      headers: cors,
      json: {
        ...catalog,
        revision: 'a'.repeat(64),
        products: catalog.products.map((p) => (p.id === product ? { ...p, priceMinor } : p)),
        ordering: { ...catalog.ordering, serviceChargeBps: 10000, taxBps: 0 },
      },
    }),
  );
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  let posts = 0;
  await page.route('https://orders.test/functions/v1/order-intake**', (r) => {
    if (r.request().method() === 'POST') posts++;
    return r.abort();
  });
  await page.goto('/menu');
  await page.locator(`[data-product="${product}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('button', { name: 'Increase quantity', exact: true }).click();
  await expect(detail.getByRole('button', { name: 'Add · Price unavailable' })).toBeDisabled();
  await detail.getByRole('button', { name: 'Decrease quantity', exact: true }).click();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(
    bag.getByRole('alert').filter({ hasText: 'total cannot be calculated safely' }),
  ).toBeVisible();
  await expect(bag.getByRole('button', { name: /^Checkout/ })).toBeDisabled();
  expect(errors).toEqual([]);
  expect(posts).toBe(0);
});
