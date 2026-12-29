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
    await page.screenshot({ path: info.outputPath('customization.png') });
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await tile.click();
    await expect(detail.getByRole('checkbox', { name: 'Without Onion' })).not.toBeChecked();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    if (width > 900)
      await expect(
        page
          .getByRole('complementary', { name: 'Your bag' })
          .getByText('Without Onion', { exact: true }),
      ).toBeVisible();
    await page
      .getByRole('button', { name: width > 900 ? 'Cart' : 'View bag', exact: true })
      .click();
    const bag = page.getByRole('dialog', { name: 'Your bag' });
    await expect(bag.locator('.v14-cart-line')).toHaveCount(2);
    await expect(bag.getByText('Without Onion', { exact: true })).toBeVisible();
    await bag.getByRole('button', { name: /^Checkout ·/ }).click();
    const checkout = page.getByRole('dialog', { name: 'Checkout' });
    await expect(checkout.getByText('Without Onion', { exact: true })).toBeVisible();
    const edits = checkout.getByRole('button', { name: 'Edit ingredients', exact: true });
    await expect(edits).toHaveCount(2);
    await edits.nth(1).click();
    await checkout.getByRole('button', { name: 'Remove Onion', exact: true }).click();
    await expect(checkout.getByText('Without Onion', { exact: true })).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('checkout-ingredient-removed.png') });
    // Adding the original product again must not merge into the line edited in checkout.
    await checkout.getByRole('button', { name: 'Close cart' }).click();
    await tile.click();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await tile.click();
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    await page
      .getByRole('button', { name: width > 900 ? 'Cart' : 'View bag', exact: true })
      .click();
    await expect(bag.locator('.v14-cart-line')).toHaveCount(3);
    await expect(bag.getByText('Without Onion', { exact: true })).toHaveCount(2);
    await bag
      .locator('.v14-cart-line')
      .nth(2)
      .getByRole('button', { name: 'Remove TUXIFY Double', exact: true })
      .click();
    await bag.getByRole('button', { name: /^Checkout ·/ }).click();
    await checkout.getByRole('button', { name: 'Edit ingredients', exact: true }).nth(1).click();
    await checkout.getByRole('button', { name: 'Restore Onion', exact: true }).click();
    await expect(checkout.getByText('Without Onion', { exact: true })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('checkout-ingredient-editor.png') });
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
    expect(submitted.quotedTotalMinor).toBe(
      catalog.products.find((entry) => entry.id === product)!.priceMinor * 2,
    );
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
  current = { ...catalog, revision: 'b'.repeat(64) };
  await page.reload();
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByText('Without Onion', { exact: true })).toBeVisible();
  await expect(bag.getByRole('alert')).toContainText('Ingredient choices changed');
  await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  expect(calls).toBe(0);
});
