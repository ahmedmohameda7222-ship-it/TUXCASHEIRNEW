import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const orderUrl = 'https://orders.test/functions/v1/order-intake';
const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const token = 'a'.repeat(64);
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const receipt = {
  schemaVersion: 1,
  requestId: '90000000-0000-4000-8000-000000000001',
  status: 'PENDING',
  orderNumber: 'ON-14',
  trackingToken: token,
};

async function openCheckout(page: Page, currentPrice: () => number = () => 18000) {
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        ...catalog,
        ordering: { ...catalog.ordering, requireCustomerPhone: false },
        products: catalog.products.map((product) =>
          product.id === productId ? { ...product, priceMinor: currentPrice() } : product,
        ),
      }),
    }),
  );
  await page.goto('/order-now');
  await page.locator(`[data-product="${productId}"]`).click();
  await page
    .getByRole('dialog', { name: 'TUXIFY Double' })
    .getByRole('button', { name: /^Add ·/ })
    .click();
  const bag =
    (page.viewportSize()?.width ?? 1440) <= 900
      ? page.getByRole('button', { name: 'View bag' })
      : page.getByRole('button', { name: 'Cart', exact: true });
  await bag.click();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  return page.getByRole('dialog', { name: 'Checkout' });
}
const place = (page: Page) => page.getByRole('button', { name: /^Place order ·/ });

for (const width of [390, 1440]) {
  test(`exact split and required contact at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const checkout = await openCheckout(page);
    const sent: unknown[] = [];
    await page.route(orderUrl, async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      const body = route.request().postDataJSON();
      if (body.action === 'TRACK_ORDER')
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            schemaVersion: 1,
            orderNumber: 'ON-14',
            status: 'REJECTED',
            updatedAt: new Date().toISOString(),
            rejectionReason: 'Sorry, the burger is sold out.',
          }),
        });
      sent.push(body);
      return route.fulfill({
        status: 202,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(receipt),
      });
    });
    await checkout.getByRole('button', { name: 'Split payment' }).click();
    await expect(checkout.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
    await expect(checkout.getByRole('button', { name: 'InstaPay', exact: true })).toBeVisible();
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveValue('');
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('Your name').fill('Test Guest');
    await checkout.getByLabel('Contact number').fill('01012');
    await checkout.getByLabel('Cash amount (EGP)').fill('80');
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('Contact number').fill('٠١٠١٢٣٤٥٦٧٨');
    await checkout.getByLabel('InstaPay amount (EGP)').fill('99.99');
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveValue('80.01');
    await expect(place(page)).toBeEnabled();
    await checkout.getByLabel('InstaPay amount (EGP)').fill('180');
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveValue('0');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('InstaPay amount (EGP)').fill('181');
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveValue('');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('Cash amount (EGP)').fill('1.001');
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('Cash amount (EGP)').fill('');
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('');
    await expect(place(page)).toBeDisabled();
    await checkout.getByLabel('InstaPay amount (EGP)').pressSequentially('100');
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveValue('80');
    await expect(place(page)).toBeEnabled();
    await expect(checkout.getByText('Split matches the order total.')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`split-${width}.png`) });
    await place(page).click();
    await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      customer: { name: 'Test Guest', phone: '01012345678' },
      paymentPreference: 'MIXED',
      quotedTotalMinor: 18000,
      paymentAllocations: [
        { method: 'CASH', amountMinor: 8000 },
        { method: 'INSTAPAY', amountMinor: 10000 },
      ],
    });
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.getByText('Order rejected', { exact: true })).toBeVisible();
    await expect(page.getByText('Sorry, the burger is sold out.', { exact: true })).toBeVisible();
  });
}

for (const [label, method] of [
  ['Cash', 'CASH'],
  ['InstaPay', 'INSTAPAY'],
] as const) {
  test(`full ${label} is explicit requested allocation, no amount typing`, async ({ page }) => {
    const checkout = await openCheckout(page);
    const sent: unknown[] = [];
    await page.route(orderUrl, async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      sent.push(route.request().postDataJSON());
      return route.fulfill({
        status: 202,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(receipt),
      });
    });
    await checkout.getByLabel('Your name').fill('Test Guest');
    await checkout.getByLabel('Contact number').fill('01012345678');
    await checkout.getByRole('button', { name: label, exact: true }).click();
    await expect(checkout.getByLabel('Cash amount (EGP)')).toHaveCount(0);
    await place(page).click();
    await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
    expect(sent[0]).toMatchObject({
      paymentPreference: method,
      quotedTotalMinor: 18000,
      paymentAllocations: [{ method, amountMinor: 18000 }],
    });
  });
}

test('stale server quote requires explicit review before any new request', async ({ page }) => {
  let price = 18000;
  const checkout = await openCheckout(page, () => price);
  const sent: {
    idempotencyKey: string;
    quotedTotalMinor: number;
    paymentAllocations: unknown[];
  }[] = [];
  await page.route(orderUrl, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) {
      price = 19000;
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify({
          schemaVersion: 1,
          error: { code: 'quote_changed', currentTotalMinor: 19000 },
        }),
      });
    }
    return route.fulfill({
      status: 202,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(receipt),
    });
  });
  await checkout.getByLabel('Your name').fill('Test Guest');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await place(page).click();
  await expect(checkout.getByRole('button', { name: 'Confirm updated total' })).toBeEnabled();
  await expect(place(page)).toBeDisabled();
  expect(sent).toHaveLength(1);
  await checkout.getByRole('button', { name: 'Confirm updated total' }).click();
  await expect(place(page)).toHaveText('Place order · EGP 190');
  await place(page).click();
  await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
  expect(sent[1]).toMatchObject({
    quotedTotalMinor: 19000,
    paymentAllocations: [{ method: 'CASH', amountMinor: 19000 }],
  });
});

test('future delivery tracking uses delivery stages only, without enabling delivery checkout', async ({
  page,
}) => {
  await page.addInitScript(
    ({ token }) =>
      localStorage.setItem(
        'tux-tracked-orders-v1',
        JSON.stringify([{ orderNumber: 'ON-51', trackingToken: token }]),
      ),
    { token },
  );
  let status = 'PREPARING';
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(catalog),
    }),
  );
  await page.route(orderUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        schemaVersion: 1,
        orderNumber: 'ON-51',
        status,
        fulfillmentPreference: 'DELIVERY',
        updatedAt: new Date().toISOString(),
      }),
    }),
  );
  await page.goto('/track-order');
  await expect(page.locator('.status-label')).toHaveText('Approved');
  await expect(page.getByText('Ready for pickup', { exact: true })).toHaveCount(0);
  status = 'OUT_FOR_DELIVERY';
  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(page.locator('.status-label')).toHaveText('In delivery');
  status = 'DELIVERED';
  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(page.locator('.status-label')).toHaveText('Delivered');
  await expect(page.getByText('Collected', { exact: true })).toHaveCount(0);
});

test('lost response before commit then changed quote never releases the original key', async ({
  page,
}) => {
  let price = 18000;
  const checkout = await openCheckout(page, () => price);
  const sent: unknown[] = [];
  await page.route(orderUrl, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) {
      // Original server task is still in-flight, not yet visible to the second request.
      price = 19000;
      return route.abort();
    }
    if (sent.length === 2)
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify({
          schemaVersion: 1,
          error: { code: 'quote_changed', currentTotalMinor: 19000 },
        }),
      });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(receipt),
    });
  });
  await checkout.getByLabel('Your name').fill('Test Guest');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await place(page).click();
  await expect(page.getByText('We could not place your order', { exact: false })).toBeVisible();
  const saved = await page.evaluate(() =>
    localStorage.getItem('tux:menu:pending-online-order-attempt:v1'),
  );
  expect(saved).toBeTruthy();
  await page.reload();
  await page.getByRole('button', { name: 'Cart', exact: true }).click();
  await page.getByRole('button', { name: 'Retry previous order' }).click();
  await expect(
    page.getByText('Your previous request may already have reached TUX.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm updated total' })).toHaveCount(0);
  const after = await page.evaluate(() =>
    localStorage.getItem('tux:menu:pending-online-order-attempt:v1'),
  );
  expect(after).toEqual(saved);
  // Original transaction has now committed, so a later exact retry obtains its receipt.
  await page.getByRole('button', { name: 'Retry previous order' }).click();
  await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
});
