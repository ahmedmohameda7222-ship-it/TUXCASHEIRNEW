import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const url = 'https://orders.test/functions/v1/order-intake';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const receipt = {
  schemaVersion: 1,
  requestId: '90000000-0000-4000-8000-000000000001',
  status: 'PENDING',
  orderNumber: 'ON-123',
  trackingToken: 'a'.repeat(64),
};
async function catalogRoute(context: BrowserContext, paused: () => boolean = () => false) {
  await context.route(/^https:\/\//, (route) => route.abort());
  await context.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        ...catalog,
        ordering: {
          ...catalog.ordering,
          available: !paused(),
          onlineOrdersPaused: paused(),
        },
      }),
    }),
  );
}
async function openBag(page: Page, add = false) {
  await page.goto('/order-now');
  if (add) {
    await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
    await page
      .getByRole('dialog', { name: 'TUXIFY Double' })
      .getByRole('button', { name: /^Add ·/ })
      .click();
    await expect(page.getByRole('dialog', { name: 'TUXIFY Double' })).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Cart', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Your bag', exact: true })).toBeVisible();
}
async function fillCheckout(page: Page) {
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  await page.getByLabel('Your name').fill('Fixture customer');
  await page.getByLabel('Contact number').fill('01000000000');
  await page.getByRole('button', { name: 'Split payment' }).click();
  await page.getByLabel('Cash amount (EGP)').fill('80');
  await page.getByLabel('InstaPay amount (EGP)').fill('100');
}
const place = (page: Page) => page.getByRole('button', { name: /^Place order ·/ });

test('two existing tabs cannot place duplicate orders even after first success', async ({
  context,
  page,
}) => {
  await catalogRoute(context);
  const payloads: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(url, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    payloads.push(route.request().postDataJSON());
    await gate;
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(receipt),
    });
  });
  const second = await context.newPage();
  try {
    await openBag(page, true);
    // The second tab loads the same durable cart BEFORE either submits.
    await openBag(second);
    await fillCheckout(page);
    await fillCheckout(second);
    await place(page).click();
    await expect.poll(() => payloads.length).toBe(1);
    await expect(page.getByText('Sending your order. Please wait up to 15 seconds.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry previous order' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Clear previous attempt' })).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Boolean(localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
      ),
    ).toBe(true);
    await place(second).click();
    await expect(
      second.getByText('Another tab is sending an order.', { exact: false }),
    ).toBeVisible({ timeout: 3000 });
    expect(payloads).toHaveLength(1);
    release();
    await expect(page.getByText('ON-123', { exact: true })).toBeVisible();
    // The completed cart is now synchronized to the second tab rather than
    // leaving a stale Place order button. It must still be fenced from posting.
    await expect(
      second.getByText('Checkout changed in another tab.', { exact: false }),
    ).toBeVisible();
    await expect(second.getByText('Your bag is empty.')).toBeVisible();
    await expect(place(second)).toHaveCount(0);
    await expect(second.getByRole('button', { name: 'Refresh menu', exact: true })).toBeVisible();
    await expect.poll(() => second.evaluate(() => localStorage.getItem('tux-cart'))).toBe('[]');
    await expect
      .poll(() =>
        second.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
      )
      .toBeNull();
    expect(payloads).toHaveLength(1);
  } finally {
    release();
    await second.close();
  }
});

test('lost response then reload and paused ordering recovers exact request and receipt', async ({
  context,
  page,
}) => {
  let paused = false;
  await catalogRoute(context, () => paused);
  const payloads: unknown[] = [];
  await context.route(url, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    payloads.push(route.request().postDataJSON());
    if (payloads.length === 1) {
      // Fixture records first request but loses response; no real backend.
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(receipt),
    });
  });
  await openBag(page, true);
  await fillCheckout(page);
  await place(page).click();
  await expect(page.getByText('We could not place your order', { exact: false })).toBeVisible();
  expect(payloads).toHaveLength(1);
  paused = true;
  await openBag(page);
  await expect(page.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry previous order' }).click();
  await expect(page.getByText('ON-123', { exact: true })).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
});

test('browser with no atomic lock support fails closed with actionable text', async ({
  context,
  page,
}) => {
  await context.addInitScript(() =>
    Object.defineProperty(navigator, 'locks', { value: undefined }),
  );
  await catalogRoute(context);
  let requests = 0;
  await context.route(url, async (route) => {
    requests++;
    await route.abort();
  });
  await openBag(page, true);
  await expect(
    page.getByText('Secure checkout recovery storage is unavailable.', { exact: false }),
  ).toBeVisible();
  await expect(page.locator('.v14-cart-line')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  await expect(place(page)).toHaveCount(0);
  // Clear browsing-only state without attempting to write or retire anything.
  await page.getByRole('button', { name: 'Clear bag', exact: true }).click();
  await expect(page.getByText('Your bag is empty.')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBeNull();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
    )
    .toBeNull();
  expect(requests).toBe(0);
});

for (const malformed of [false, true]) {
  test(`no atomic lock preserves ${malformed ? 'corrupt' : 'valid'} durable journal and cart`, async ({
    page,
    context,
  }) => {
    const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
    const cart = JSON.stringify([
      { id: productId, name: 'TUXIFY Double', quantity: 1, price: 180 },
    ]);
    const journal = malformed
      ? '{broken'
      : JSON.stringify({
          fingerprint: JSON.stringify({
            schemaVersion: 1,
            shopId: '11111111-1111-4111-8111-111111111111',
            customer: { name: 'Previous fixture customer', phone: '01012345678', address: null },
            fulfillmentPreference: 'PICKUP',
            paymentPreference: 'CASH',
            items: [
              {
                productId,
                quantity: 1,
                addonProductIds: [],
                modifierSelections: [],
                comboBeverageProductId: null,
                note: null,
              },
            ],
            orderNote: null,
          }),
          idempotencyKey: '90000000-0000-4000-8000-000000000011',
          customerAuthUserId: null,
        });
    await context.addInitScript(
      ({ cart, journal }) => {
        Object.defineProperty(navigator, 'locks', { value: undefined });
        localStorage.setItem('tux-cart', cart);
        localStorage.setItem('tux:menu:pending-online-order-attempt:v1', journal);
      },
      { cart, journal },
    );
    await catalogRoute(context);
    let requests = 0;
    await context.route(url, (route) => {
      requests++;
      return route.abort();
    });
    await openBag(page);
    await expect(page.getByRole('button', { name: 'Retry previous order' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Clear previous attempt' })).toBeDisabled();
    await page.getByRole('button', { name: 'Remove TUXIFY Double' }).click();
    await expect(page.getByText('Your bag is empty.')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBe(cart);
    expect(
      await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
    ).toBe(journal);
    expect(requests).toBe(0);
  });
}

test('received receipt stays successful and exact retry survives a failed durable cart clear', async ({
  context,
  page,
}) => {
  await catalogRoute(context);
  const payloads: unknown[] = [];
  await context.route(url, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    payloads.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(receipt),
    });
  });
  await openBag(page, true);
  await fillCheckout(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'tux-cart' && value === '[]')
        throw new DOMException('Injected durable cart storage failure', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  await place(page).click();
  await expect(page.getByText('ON-123', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
  ).toContain((payloads[0] as { idempotencyKey: string }).idempotencyKey);
  await expect(page.getByRole('button', { name: 'Start another order' })).toBeDisabled();
  await expect(
    page.getByText('Your order was received, but checkout could not finish saving.', {
      exact: false,
    }),
  ).toBeVisible();
  expect(payloads).toHaveLength(1);
  // A fresh document removes only our injected Storage prototype fault.
  await openBag(page);
  await page.getByRole('button', { name: 'Retry previous order' }).click();
  await expect(page.getByText('ON-123', { exact: true })).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
    )
    .toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBe('[]');
});
