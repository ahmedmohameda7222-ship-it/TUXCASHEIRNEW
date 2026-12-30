import { expect, test, type Page } from '@playwright/test';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const CATALOG_URL = 'https://catalog.test/functions/v1/catalog-public';
const ORDER_INTAKE_URL = 'https://orders.test/functions/v1/order-intake';
const REQUEST_ID = '90000000-0000-4000-8000-000000000001';

const categoryRows = [
  ['20000000-0000-4000-8000-000000000001', 'burgers', 'Burgers'],
  ['20000000-0000-4000-8000-000000000002', 'hawawshi', 'Hawawshi'],
  ['20000000-0000-4000-8000-000000000003', 'fries', 'Fries'],
  ['20000000-0000-4000-8000-000000000004', 'combos', 'Combos'],
  ['20000000-0000-4000-8000-000000000005', 'drinks', 'Drinks'],
] as const;

const productRows = [
  [
    '30000000-0000-4000-8000-000000000001',
    categoryRows[0][0],
    'canonical-tux-burger',
    'Canonical Tux Burger',
    19050,
    'TUX',
  ],
  [
    '30000000-0000-4000-8000-000000000002',
    categoryRows[0][0],
    'canonical-tuxify',
    'Canonical Tuxify',
    18000,
    'TUXIFY',
  ],
  [
    '30000000-0000-4000-8000-000000000003',
    categoryRows[1][0],
    'canonical-hawawshi',
    'Canonical Hawawshi',
    12000,
    null,
  ],
  [
    '30000000-0000-4000-8000-000000000004',
    categoryRows[2][0],
    'canonical-fries',
    'Canonical Fries',
    3000,
    null,
  ],
  [
    '30000000-0000-4000-8000-000000000005',
    categoryRows[3][0],
    'canonical-combo',
    'Canonical Combo',
    6000,
    null,
  ],
  [
    '30000000-0000-4000-8000-000000000006',
    categoryRows[4][0],
    'canonical-drink',
    'Canonical Drink',
    2500,
    null,
  ],
] as const;

const catalogFixture = {
  schemaVersion: 2,
  shopId: SHOP_ID,
  revision: 'a'.repeat(64),
  categories: categoryRows.map(([id, slug, name], sortOrder) => ({
    id,
    slug,
    name,
    description: `${name} canonical category`,
    active: true,
    sortOrder,
  })),
  products: productRows.map(([id, categoryId, slug, name, priceMinor, family], sortOrder) => ({
    id,
    slug,
    categoryId,
    name,
    description: `${name} canonical product`,
    priceMinor,
    imageUrl: null,
    family,
    bestSeller: sortOrder === 0,
    active: true,
    soldOut: false,
    isCombo: slug.includes('combo'),
    sortOrder: 0,
  })),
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
  ordering: {
    available: true,
    temporaryClosed: false,
    onlineOrdersPaused: false,
    minimumOrderMinor: 0,
    fulfillmentPreferences: ['PICKUP', 'DELIVERY'],
    paymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
  },
};

async function installCatalogFixture(page: Page): Promise<string[]> {
  const requests: string[] = [];
  await page.route(`${CATALOG_URL}**`, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(catalogFixture),
    });
  });
  return requests;
}

async function openCartWithFirstProduct(page: Page): Promise<void> {
  await installCatalogFixture(page);
  await page.goto('/order-now', { waitUntil: 'networkidle' });
  await page.locator('.product:not(:disabled)').first().click();
  await page.getByRole('button', { name: /^Add · EGP/ }).click();
  await page.getByRole('button', { name: 'Cart', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Your bag' })).toBeVisible();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
}

function assertNoBrowserAuthority(payload: Record<string, unknown>): void {
  const forbidden = new Set([
    'price',
    'priceMinor',
    'subtotalMinor',
    'totalMinor',
    'deliveryFeeMinor',
    'businessDayId',
    'operator',
    'cashAmount',
    'cashReceivedMinor',
    'changeMinor',
    'zoneId',
    'payments',
  ]);
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      expect(forbidden.has(key), `browser payload contained forbidden authority field ${key}`).toBe(
        false,
      );
      visit(nested);
    }
  };
  visit(payload);
}

const routes = [
  { path: '/', text: /TUX/i },
  { path: '/order-now', text: /Our menu/i },
  { path: '/tux-burger', text: /Canonical Tux Burger/i },
  { path: '/tuxify', text: /Canonical Tuxify/i },
  { path: '/hawawshi', text: /Hawawshi/i },
  { path: '/fries', text: /Fries/i },
  { path: '/combos', text: /Combos/i },
  { path: '/drinks', text: /Drinks/i },
] as const;

for (const route of routes) {
  test(`direct entry renders ${route.path} from canonical public catalog`, async ({ page }) => {
    await installCatalogFixture(page);
    const response = await page.goto(route.path, { waitUntil: 'networkidle' });

    expect(response?.ok()).toBe(true);
    await expect(page.locator('body')).toContainText(route.text);
  });
}

test('uses catalog-public UUID identity, family, and priceMinor without stale fallback', async ({
  page,
}) => {
  const requests = await installCatalogFixture(page);
  await page.goto('/tux-burger', { waitUntil: 'networkidle' });

  await expect(page.getByText('Canonical Tux Burger', { exact: true })).toBeVisible();
  await expect(page.getByText('Canonical Tuxify', { exact: true })).toHaveCount(0);
  await expect(page.getByText('EGP 190.5', { exact: true })).toBeVisible();
  await expect(page.getByText('Double Tux Burger', { exact: true })).toHaveCount(0);
  expect(requests).toEqual([`${CATALOG_URL}?shopId=${SHOP_ID}&schemaVersion=2&includeHours=1`]);
});

test('an open customer menu reflects a newly published price after tab focus', async ({ page }) => {
  let published = false;
  let reads = 0;
  const updatedCatalog = {
    ...catalogFixture,
    revision: 'b'.repeat(64),
    products: catalogFixture.products.map((product, index) =>
      index === 0 ? { ...product, priceMinor: 21500 } : product,
    ),
  };
  await page.route(`${CATALOG_URL}**`, async (route) => {
    reads += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(published ? updatedCatalog : catalogFixture),
    });
  });

  await page.goto('/tux-burger', { waitUntil: 'networkidle' });
  await expect(page.getByText('EGP 190.5', { exact: true })).toBeVisible();

  published = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('EGP 215', { exact: true })).toBeVisible();
  expect(reads).toBeGreaterThanOrEqual(2);
});

test('shows explicit unavailable state instead of checked-in catalog data', async ({ page }) => {
  await page.route(`${CATALOG_URL}**`, async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1,
        error: { code: 'catalog_unavailable' },
      }),
    });
  });
  await page.goto('/order-now', { waitUntil: 'networkidle' });

  await expect(page.getByText(/We couldn't load the menu/i)).toBeVisible();
  await expect(page.getByText('Single Tux Burger', { exact: true })).toHaveCount(0);
});

test('legacy customer-runtime admin route is retired', async ({ page }) => {
  await installCatalogFixture(page);
  await page.goto('/admin', { waitUntil: 'networkidle' });

  await expect(page.getByText('Page not found', { exact: true })).toBeVisible();
  await expect(page.getByText(/Admin Login/i)).toHaveCount(0);
});

test('home images have real dimensions once visible, including deferred assets', async ({
  page,
}) => {
  await installCatalogFixture(page);
  await page.goto('/', { waitUntil: 'networkidle' });

  // Responsive layouts may contain intentionally hidden image duplicates.
  // Exercise the displayed assets, including images below the initial viewport.
  const images = page.locator('img:visible');
  const count = await images.count();
  expect(count).toBeGreaterThan(0);

  for (let index = 0; index < count; index += 1) {
    const image = images.nth(index);
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(async () =>
        image.evaluate((element) => {
          const node = element as HTMLImageElement;
          if (!node.getAttribute('src') && !node.currentSrc) return true;
          return node.complete && node.naturalWidth > 0 && node.naturalHeight > 0;
        }),
      )
      .toBe(true);
  }
});

test('canonical category slug survives product deep-route entry', async ({ page }) => {
  await installCatalogFixture(page);
  await page.goto('/products/burgers', { waitUntil: 'networkidle' });

  await expect(page).toHaveURL(/\/products\/burgers$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Our menu' })).toBeVisible();
  await expect(page.getByText('Canonical Tux Burger', { exact: true })).toBeVisible();
  await expect(page.getByText('Canonical Tuxify', { exact: true })).toBeVisible();
});

test('pickup-only checkout persists a PENDING canonical order before any WhatsApp continuation even with stale delivery policy', async ({
  page,
}) => {
  await openCartWithFirstProduct(page);
  await expect(page.getByRole('heading', { name: 'Order as' })).toHaveCount(0);
  let submitted: Record<string, unknown> | null = null;
  let popupCount = 0;
  page.on('popup', () => {
    popupCount += 1;
  });
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, requestId: REQUEST_ID, status: 'PENDING' }),
    });
  });

  await page.getByPlaceholder('Full name').fill('Ahmed Mohamed');
  await page.getByLabel('Contact number').fill('01012345678');
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeDisabled();
  await expect(page.getByPlaceholder('Enter your full address')).toHaveCount(0);
  await page.getByRole('button', { name: /Pickup/i }).click();
  await page.getByRole('button', { name: 'Split payment' }).click();
  await page.getByLabel('Cash amount (EGP)').fill('90.50');
  await page.getByLabel('InstaPay amount (EGP)').fill('100');
  await page.getByRole('button', { name: /^Place order ·/ }).click();

  await expect(page.getByText(/Order received/i)).toBeVisible();
  await expect(page.getByText(/Track it for confirmation and updates/i)).toBeVisible();
  await expect(page.getByText(REQUEST_ID, { exact: false })).toHaveCount(0);
  await expect(
    page.getByText('Your order number is not available yet.', { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Contact TUX Test Shop on WhatsApp' }),
  ).toBeVisible();
  expect(popupCount).toBe(0);
  await page.evaluate(() => {
    window.open = (url) => {
      document.body.dataset.fixtureSupportUrl = String(url);
      return null;
    };
  });
  await page.getByRole('button', { name: 'Contact TUX Test Shop on WhatsApp' }).click();
  const support = await page.evaluate(() => document.body.dataset.fixtureSupportUrl);
  expect(new URL(support!).pathname).toBe('/201000000000');
  expect(new URL(support!).searchParams.get('text')).toContain(REQUEST_ID);
  expect(popupCount).toBe(0);
  expect(submitted).not.toBeNull();
  const payload = submitted!;
  expect(payload.schemaVersion).toBe(1);
  expect(payload.shopId).toBe(SHOP_ID);
  expect(payload.idempotencyKey).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(payload.customer).toEqual({
    name: 'Ahmed Mohamed',
    phone: '01012345678',
    address: null,
  });
  expect(payload.fulfillmentPreference).toBe('PICKUP');
  expect(payload.paymentPreference).toBe('MIXED');
  expect(payload.quotedTotalMinor).toBe(19050);
  expect(payload.paymentAllocations).toEqual([
    { method: 'CASH', amountMinor: 9050 },
    { method: 'INSTAPAY', amountMinor: 10000 },
  ]);
  expect(payload.items).toEqual([
    {
      productId: productRows[0][0],
      quantity: 1,
      addonProductIds: [],
      modifierSelections: [],
      comboBeverageProductId: null,
      note: null,
    },
  ]);
  expect(payload.orderNote).toBeNull();
  assertNoBrowserAuthority(payload);
});

test('network retry reuses the same idempotency key and does not clear the cart before success', async ({
  page,
}) => {
  await openCartWithFirstProduct(page);
  const submittedKeys: string[] = [];
  let attempt = 0;
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    attempt += 1;
    const body = route.request().postDataJSON() as { idempotencyKey: string };
    submittedKeys.push(body.idempotencyKey);
    if (attempt === 1) {
      await route.abort('failed');
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, requestId: REQUEST_ID, status: 'PENDING' }),
    });
  });

  await page.getByPlaceholder('Full name').fill('Ahmed Mohamed');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: /Pickup/i }).click();
  await page.getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('button', { name: /^Place order ·/ }).click();

  await expect(page.getByText(/could not place your order/i)).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem('tux-cart') ?? '[]').map(
        (item: { name: string }) => item.name,
      ),
    ),
  ).toContain('Canonical Tux Burger');
  await page.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(page.getByText(/Order received/i)).toBeVisible();

  expect(submittedKeys).toHaveLength(2);
  expect(submittedKeys[1]).toBe(submittedKeys[0]);
});

test('pickup Mixed Payment preserves requested allocation and omits delivery identity and actual settlement', async ({
  page,
}) => {
  await openCartWithFirstProduct(page);
  let submitted: Record<string, unknown> | null = null;
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, requestId: REQUEST_ID, status: 'PENDING' }),
    });
  });

  await page.getByPlaceholder('Full name').fill('Ahmed Mohamed');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: /Pickup/i }).click();
  await page.getByRole('button', { name: 'Split payment' }).click();
  await page.getByLabel('Cash amount (EGP)').fill('90.50');
  await page.getByLabel('InstaPay amount (EGP)').fill('100');

  await expect(page.getByLabel('Cash amount (EGP)')).toHaveValue('90.50');
  await expect(page.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
  await expect(page.getByPlaceholder('01XXXXXXXXX')).toHaveCount(1);
  await page.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(page.getByText(/Order received/i)).toBeVisible();

  expect(submitted).not.toBeNull();
  const payload = submitted!;
  expect(payload.customer).toEqual({ name: 'Ahmed Mohamed', phone: '01012345678', address: null });
  expect(payload.fulfillmentPreference).toBe('PICKUP');
  expect(payload.paymentPreference).toBe('MIXED');
  expect(payload.quotedTotalMinor).toBe(19050);
  expect(payload.paymentAllocations).toEqual([
    { method: 'CASH', amountMinor: 9050 },
    { method: 'INSTAPAY', amountMinor: 10000 },
  ]);
  assertNoBrowserAuthority(payload);
});

test('public account gates off: unsolicited Google or email callback cannot authenticate and guest browsing remains available', async ({
  page,
}) => {
  await installCatalogFixture(page);
  const authRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/auth/v1/')) authRequests.push(request.url());
  });
  await page.goto('/account/google?code=fixture-never-exchange');
  await expect(page.getByText('Accounts are currently unavailable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).search).toBe('');
  await page.goto('/account/email-action#type=signup&token_hash=' + 'a'.repeat(56));
  await expect(page.getByText('Customer accounts are currently unavailable.')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.goto('/menu');
  await expect(page.getByText('Canonical Tux Burger', { exact: true }).first()).toBeVisible();
  expect(authRequests).toEqual([]);
});
