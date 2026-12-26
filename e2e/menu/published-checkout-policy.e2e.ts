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
