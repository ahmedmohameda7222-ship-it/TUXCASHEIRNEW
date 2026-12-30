import { test, expect } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';
const product = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const option = '82000000-0000-4000-8000-000000000011';
const snapshot = {
  ...catalog,
  revision: 'a'.repeat(64),
  products: catalog.products.map((p) =>
    p.id === product ? { ...p, removableIngredients: [{ id: option, label: 'Onion' }] } : p,
  ),
};
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
for (const width of [390, 1440])
  test(`removing an ingredient creates a distinct line and checkout sends only its option ID (${width}px)`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const payloads: unknown[] = [];
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
      route.fulfill({ json: snapshot, headers: cors }),
    );
    await page.route('https://orders.test/functions/v1/order-intake**', async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      const body = route.request().postDataJSON();
      if (body.action === 'TRACK_ORDER')
        return route.fulfill({
          json: {
            schemaVersion: 1,
            orderNumber: 'ON-42',
            status: 'SUBMITTED',
            updatedAt: new Date().toISOString(),
          },
          headers: cors,
        });
      payloads.push(body);
      return route.fulfill({
        status: 202,
        json: {
          schemaVersion: 1,
          requestId: '90000000-0000-4000-8000-000000000001',
          status: 'PENDING',
          orderNumber: 'ON-42',
          trackingToken: 'a'.repeat(64),
        },
        headers: cors,
      });
    });
    await page.goto('/menu');
    await page.getByRole('searchbox', { name: 'Search menu' }).fill('TUXIFY Double');
    const tile = page.locator(`[data-product="${product}"]`);
    await tile.click();
    const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
    await detail.getByRole('checkbox', { name: 'Without Onion' }).check();
    await detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
    await detail.getByRole('button', { name: 'Increase quantity' }).click();
    await expect(detail.getByRole('button', { name: 'Add · EGP 480' })).toBeEnabled();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await expect(detail).toHaveCount(0);
    await tile.click();
    await expect(detail.getByRole('checkbox', { name: 'Without Onion' })).not.toBeChecked();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await expect(detail).toHaveCount(0);
    const before = JSON.parse(
      (await page.evaluate(() => localStorage.getItem('tux-cart'))) ?? '[]',
    ) as Array<{
      id: string;
      quantity: number;
      extras?: { id: string }[];
      removedIngredients?: { id: string }[];
    }>;
    expect(before.map((i) => i.quantity)).toEqual([2, 1]);
    const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
    if (width > 900) {
      const desktop = page.getByRole('complementary', { name: 'Your bag' });
      await expect(desktop.getByText('Without Onion', { exact: true })).toBeVisible();
      await desktop.getByRole('button', { name: 'Edit product', exact: true }).nth(0).click();
    } else {
      await page.getByRole('button', { name: 'View bag', exact: true }).click();
      await bag.getByRole('button', { name: 'Edit product', exact: true }).nth(0).click();
    }
    const edit = page.getByRole('dialog', { name: 'Edit TUXIFY Double', exact: true });
    await expect(edit).toBeVisible();
    await expect(edit.getByRole('checkbox', { name: 'Without Onion' })).toBeChecked();
    await expect(
      edit.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' }),
    ).toBeEnabled();
    await expect(edit.getByRole('button', { name: 'Update product · EGP 480' })).toBeEnabled();
    await edit.getByRole('checkbox', { name: 'Without Onion' }).uncheck();
    await edit.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' }).click();
    await expect(edit.getByRole('button', { name: 'Update product · EGP 360' })).toBeEnabled();
    await edit.getByRole('button', { name: 'Close dialog' }).click();
    await expect(bag).toBeVisible();
    expect(
      JSON.parse((await page.evaluate(() => localStorage.getItem('tux-cart'))) ?? '[]'),
    ).toEqual(before);
    await expect(bag.locator('.v14-cart-line')).toHaveCount(2);
    await expect(bag.getByRole('button', { name: 'Edit product', exact: true })).toHaveCount(2);
    await bag.getByRole('button', { name: 'Edit product', exact: true }).nth(1).click();
    await expect(edit.getByRole('checkbox', { name: 'Without Onion' })).not.toBeChecked();
    await expect(
      edit.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' }),
    ).toBeDisabled();
    await edit.getByRole('checkbox', { name: 'Without Onion' }).check();
    await edit.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
    await expect(edit.getByRole('button', { name: 'Update product · EGP 240' })).toBeEnabled();
    await edit.screenshot({ path: info.outputPath('edit-product.png') });
    await edit.getByRole('button', { name: 'Update product · EGP 240' }).click();
    await expect(edit).toHaveCount(0);
    await expect(bag.locator('.v14-cart-line')).toHaveCount(2);
    await expect(bag.getByText('Without Onion', { exact: true })).toHaveCount(2);
    const edited = JSON.parse(
      (await page.evaluate(() => localStorage.getItem('tux-cart'))) ?? '[]',
    ) as typeof before;
    expect(edited.map((i) => i.id)).toEqual(before.map((i) => i.id));
    expect(edited.map((i) => i.quantity)).toEqual([2, 1]);
    // Same options on two independently edited lines must not merge. A plain add
    // remains a separate line even if its original identity is now occupied.
    await bag.getByRole('button', { name: 'Close cart' }).click();
    await tile.click();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await page
      .getByRole('button', { name: width > 900 ? 'Cart' : 'View bag', exact: true })
      .click();
    await expect(bag.locator('.v14-cart-line')).toHaveCount(3);
    await bag
      .locator('.v14-cart-line')
      .nth(2)
      .getByRole('button', { name: 'Remove TUXIFY Double', exact: true })
      .click();
    await expect(bag.locator('.v14-cart-line')).toHaveCount(2);
    await bag.getByRole('button', { name: 'Edit product', exact: true }).nth(1).click();
    await expect(edit.getByRole('checkbox', { name: 'Without Onion' })).toBeChecked();
    await edit.getByRole('checkbox', { name: 'Without Onion' }).uncheck();
    await edit.getByRole('button', { name: 'Decrease Extra Smashed Patty quantity' }).click();
    await edit.getByRole('button', { name: 'Update product · EGP 180' }).click();
    await expect(bag.getByText('Without Onion', { exact: true })).toHaveCount(1);
    await bag.getByRole('button', { name: /^Checkout ·/ }).click();
    const checkout = page.getByRole('dialog', { name: 'Checkout', exact: true });
    await expect(checkout.getByText('Without Onion', { exact: true })).toHaveCount(1);
    await expect(
      checkout.getByRole('button', { name: 'Edit ingredients', exact: true }),
    ).toHaveCount(0);
    await expect(checkout.getByRole('button', { name: 'Edit product', exact: true })).toHaveCount(
      0,
    );
    await checkout.screenshot({ path: info.outputPath('checkout-customization-summary.png') });
    await checkout.getByLabel('Your name').fill('Fixture customer');
    await checkout.getByLabel('Contact number').fill('01000000000');
    await checkout.getByLabel('Order note (optional)').fill('Please pack separately');
    await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
    await checkout.getByRole('button', { name: /^Place order ·/ }).click();
    await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
    expect(payloads).toHaveLength(1);
    const submitted = payloads[0] as {
      items: Array<Record<string, unknown>>;
      quotedTotalMinor: number;
      orderNote: string;
    };
    expect(submitted.orderNote).toBe('Please pack separately');
    expect(submitted.items).toHaveLength(2);
    expect(submitted.items[0]?.removedIngredientIds).toEqual([option]);
    expect(submitted.items[0]?.removedIngredients).toBeUndefined();
    expect(submitted.items[1]?.removedIngredientIds).toBeUndefined();
    expect(submitted.items[0]?.quantity).toBe(2);
    expect(submitted.items[0]?.addonProductIds).toEqual(['71712668-776b-5abc-a067-23581a97b46a']);
    expect(submitted.items[1]?.quantity).toBe(1);
    expect(submitted.items[1]?.addonProductIds).toEqual([]);
    expect(submitted.quotedTotalMinor).toBe(66000);
  });

test('stale ingredient selection is visible but cannot be sent after product configuration changes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let current: unknown = snapshot;
  let calls = 0;
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
    route.fulfill({ json: current, headers: cors }),
  );
  await page.route('https://orders.test/functions/v1/order-intake**', (route) => {
    if (route.request().method() === 'POST') calls++;
    return route.abort();
  });
  await page.goto('/menu');
  await page.getByRole('searchbox', { name: 'Search menu' }).fill('TUXIFY Double');
  await page.locator(`[data-product="${product}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('checkbox', { name: 'Without Onion' }).check();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await expect(detail).toHaveCount(0);
  current = { ...catalog, revision: 'b'.repeat(64) };
  await page.reload();
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByText('Without Onion', { exact: true })).toBeVisible();
  await expect(bag.getByRole('alert')).toContainText('Ingredient choices changed');
  await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  expect(calls).toBe(0);
});
