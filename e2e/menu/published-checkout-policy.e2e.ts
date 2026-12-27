import { expect, test, type Page } from '@playwright/test';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const CATALOG_URL = 'https://catalog.test/functions/v1/catalog-public';
const ORDER_INTAKE_URL = 'https://orders.test/functions/v1/order-intake';

interface OrderingFixture {
  available: boolean;
  temporaryClosed: boolean;
  onlineOrdersPaused: boolean;
  minimumOrderMinor: number;
  fulfillmentPreferences: Array<'PICKUP' | 'DELIVERY'>;
  paymentPreferences: Array<'CASH' | 'INSTAPAY' | 'MIXED'>;
}

const catalogFixture = (ordering: OrderingFixture) => ({
  schemaVersion: 2,
  shopId: SHOP_ID,
  revision: 'b'.repeat(64),
  categories: [
    {
      id: '20000000-0000-4000-8000-000000000001',
      slug: 'burgers',
      name: 'Burgers',
      description: 'Burgers canonical category',
      active: true,
      sortOrder: 0,
    },
  ],
  products: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      slug: 'canonical-tux-burger',
      categoryId: '20000000-0000-4000-8000-000000000001',
      name: 'Canonical Tux Burger',
      description: 'TUX canonical product',
      priceMinor: 19_050,
      imageUrl: null,
      family: 'TUX',
      bestSeller: true,
      active: true,
      soldOut: false,
      isCombo: false,
      sortOrder: 0,
    },
  ],
  modifiers: [],
  productModifierLinks: [],
  comboBeverageOptions: [],
  shop: {
    displayName: 'TUX Test Shop',
    address: 'Road 9, Maadi',
    phone: '+201000000000',
    latitude: 29.9602,
    longitude: 31.2569,
  },
  ordering,
});

async function openCart(page: Page, ordering: OrderingFixture): Promise<void> {
  await page.route(`${CATALOG_URL}**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(catalogFixture(ordering)),
    });
  });
  await page.goto('/order-now', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Add to Cart' }).first().click();
  await page.getByRole('button', { name: 'Cart', exact: true }).click();
  await expect(page.getByText('Your Cart', { exact: true })).toBeVisible();
}

const openOrdering: OrderingFixture = {
  available: true,
  temporaryClosed: false,
  onlineOrdersPaused: false,
  minimumOrderMinor: 0,
  fulfillmentPreferences: ['PICKUP', 'DELIVERY'],
  paymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
};

test('renders published payment choices and keeps public delivery visibly unavailable', async ({
  page,
}) => {
  await openCart(page, {
    ...openOrdering,
    fulfillmentPreferences: ['PICKUP'],
    paymentPreferences: ['CASH'],
  });

  await expect(page.getByRole('button', { name: 'Pick up' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cash' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'InstaPay' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mixed Payment' })).toHaveCount(0);
});

test('blocks checkout UX when published online ordering is unavailable', async ({ page }) => {
  let orderIntakeRequests = 0;
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    orderIntakeRequests += 1;
    await route.abort();
  });
  await openCart(page, {
    ...openOrdering,
    available: false,
    onlineOrdersPaused: true,
  });

  await expect(page.getByRole('alert')).toContainText(
    'Online ordering is temporarily unavailable.',
  );
  await expect(page.getByRole('button', { name: 'Place Order' })).toBeDisabled();
  expect(orderIntakeRequests).toBe(0);
});

test('blocks checkout UX below the published minimum order in minor units', async ({ page }) => {
  let orderIntakeRequests = 0;
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    orderIntakeRequests += 1;
    await route.abort();
  });
  await openCart(page, {
    ...openOrdering,
    minimumOrderMinor: 20_000,
  });

  await expect(page.getByRole('alert')).toContainText('Minimum order is 200 EGP.');
  await expect(page.getByRole('button', { name: 'Place Order' })).toBeDisabled();
  expect(orderIntakeRequests).toBe(0);
});

test('stale published delivery-only capability cannot enable website checkout', async ({
  page,
}) => {
  let requests = 0;
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    requests += 1;
    await route.abort();
  });
  await openCart(page, { ...openOrdering, fulfillmentPreferences: ['DELIVERY'] });
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Pick up' })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText(
    'Online ordering is temporarily unavailable.',
  );
  await expect(page.getByRole('button', { name: 'Place Order' })).toBeDisabled();
  expect(requests).toBe(0);
});

for (const width of [390, 1440]) {
  test(`pickup-only checkout clearly exposes unavailable delivery at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await openCart(page, openOrdering);
    await page.getByLabel('Your Name').fill('Demo customer');
    await expect(page.getByText('Added to Cart', { exact: true })).toBeHidden();
    const pickup = page.getByRole('button', { name: 'Pick up', exact: true });
    const delivery = page.getByRole('button', { name: /Delivery.*Currently unavailable/i });
    await expect(pickup).toHaveAttribute('aria-pressed', 'true');
    await expect(delivery).toBeDisabled();
    await expect(delivery).toBeInViewport({ ratio: 1 });
    await expect(pickup).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: info.outputPath(`menu-pickup-only-${width}.png`),
      animations: 'disabled',
    });
  });
}

test('cart traps keyboard focus, exposes named controls and restores focus on Escape', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCart(page, openOrdering);
  await page.screenshot({
    path: info.outputPath('cart-keyboard-before.png'),
    animations: 'disabled',
  });
  const cart = page.getByRole('dialog', { name: 'Your Cart' });
  await expect(cart).toBeVisible();
  const close = cart.getByRole('button', { name: 'Close cart' });
  await expect(close).toBeFocused();
  await expect(cart.getByRole('button', { name: /Increase quantity/ })).toBeVisible();
  await expect(cart.getByRole('button', { name: /Decrease quantity/ })).toBeVisible();
  await expect(cart.getByRole('button', { name: /Remove/ })).toBeVisible();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(
      true,
    );
  }
  await page.keyboard.press('Escape');
  await expect(cart).toBeHidden();
  await expect(page.getByRole('button', { name: 'Cart', exact: true })).toBeFocused();
});

test('pending checkout freezes intent and a lost response retries the same request without clearing cart', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  const cart = page.getByRole('dialog', { name: 'Your Cart' });
  const submitted: unknown[] = [];
  let releaseFirst!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    submitted.push(route.request().postDataJSON());
    if (submitted.length === 1) {
      await held;
      await route.abort('failed');
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1,
        requestId: '70000000-0000-4000-8000-000000000001',
        status: 'PENDING',
      }),
    });
  });
  await page.getByLabel('Your Name').fill('Demo customer');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: 'Place Order' }).click();
  try {
    await expect.poll(() => submitted.length).toBe(1);
    await expect(page.getByRole('button', { name: /Placing Order/ })).toBeDisabled();
    await expect(cart.getByRole('button', { name: /Increase quantity/ })).toBeDisabled();
    await expect(cart.getByRole('button', { name: /Decrease quantity/ })).toBeDisabled();
    await expect(cart.getByRole('button', { name: /Remove/ })).toBeDisabled();
    await expect(page.getByLabel('Your Name')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'InstaPay', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Close cart' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Your Cart' })).toBeVisible();
  } finally {
    releaseFirst();
  }
  await expect(page.getByRole('alert')).toContainText('We could not place your order');
  await expect(cart.getByRole('button', { name: /Increase quantity/ })).toBeEnabled();
  await expect(page.getByLabel('Your Name')).toHaveValue('Demo customer');
  await page.getByRole('button', { name: 'Place Order' }).click();
  await expect(page.getByText('Order received')).toBeVisible();
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toEqual(submitted[0]);
});

test('checkout timeout leaves original cart and reuses exact key even after delayed response', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  await page.clock.install();
  const requests: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) await held;
    await route
      .fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          schemaVersion: 1,
          requestId: '70000000-0000-4000-8000-000000000001',
          status: 'PENDING',
        }),
      })
      .catch(() => undefined);
  });
  await page.getByLabel('Your Name').fill('Demo customer');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: 'Place Order' }).click();
  try {
    await expect.poll(() => requests.length).toBe(1);
    await page.clock.fastForward(15_001);
    await expect(page.getByRole('alert')).toContainText('Your cart is saved');
    await expect(page.getByLabel('Your Name')).toHaveValue('Demo customer');
    await page.getByLabel('Your Name').fill('Changed customer');
    await page.getByRole('button', { name: 'Place Order' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'previous request may already have reached TUX',
    );
    expect(requests).toHaveLength(1);
    await page.getByLabel('Your Name').fill('Demo customer');
    await page.getByRole('button', { name: 'Place Order' }).click();
    await expect(page.getByText('Order received')).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
  } finally {
    release();
  }
});

test('recognized authoritative rejection allows correction and fresh intent while preserving the cart', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  const requests: { idempotencyKey: string; customer: { name: string } }[] = [];
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ schemaVersion: 1, error: { code: 'invalid_request' } }),
      });
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1,
        requestId: '70000000-0000-4000-8000-000000000001',
        status: 'PENDING',
      }),
    });
  });
  await page.getByLabel('Your Name').fill('Demo customer');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: 'Place Order' }).click();
  await expect(page.getByRole('alert')).toContainText('TUX could not accept this order');
  await page.getByLabel('Your Name').fill('Corrected customer');
  await page.getByRole('button', { name: 'Place Order' }).click();
  await expect(page.getByText('Order received')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.customer.name).toBe('Corrected customer');
  expect(requests[1]!.idempotencyKey).not.toBe(requests[0]!.idempotencyKey);
});
