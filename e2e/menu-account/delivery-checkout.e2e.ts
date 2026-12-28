import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';
const userId = 'c3300000-0000-4000-8000-000000000001';
const first = 'c3300000-0000-4000-8000-000000000002';
const second = 'c3300000-0000-4000-8000-000000000003';
const zoneId = 'c3300000-0000-4000-8000-000000000004';
const shop = '11111111-1111-4111-8111-111111111111';
const now = '2026-12-27T15:00:00Z';
const user = {
  id: userId,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'delivery@example.invalid',
  email_confirmed_at: now,
  created_at: now,
  updated_at: now,
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  identities: [],
};
const jwt =
  [
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    JSON.stringify({
      sub: userId,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]
    .map((value) => Buffer.from(value).toString('base64url'))
    .join('.') + '.fixture';
const row = (id: string, address: string, revision = 1) => ({
  id,
  auth_user_id: userId,
  address,
  building_number: '12',
  apartment_number: '3',
  landmark: 'Near the bakery',
  latitude: 29.97,
  longitude: 31.25,
  revision,
});
const respond = (route: Route, value: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(value),
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
    },
  });
async function fixture(page: Page, addresses: ReturnType<typeof row>[]) {
  const quotes: Record<string, unknown>[] = [];
  const orders: Record<string, unknown>[] = [];
  let delayA = 0;
  let feeOverride: number | null = null;
  let rejectNext = false;
  let authorityHold: { wait: Promise<void>; release: () => void } | null = null;
  let blockedAuthorityReads = 0;
  const saved = [...addresses];
  await page.route('https://customer-auth.test/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      method = request.method();
    if (method === 'OPTIONS') return respond(route, {});
    if (url.pathname === '/auth/v1/token')
      return respond(route, {
        access_token: jwt,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user,
      });
    expect(request.headers().authorization).toBe('Bearer ' + jwt);
    if (url.pathname === '/auth/v1/user') {
      const hold = authorityHold;
      if (hold) {
        blockedAuthorityReads++;
        await hold.wait;
      }
      try {
        return await respond(route, user);
      } catch {
        return;
      }
    }
    if (url.pathname === '/rest/v1/menu_customer_profiles')
      return respond(route, [
        { user_id: userId, name: 'Delivery customer', contact_number: '01012345678' },
      ]);
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') {
      expect(url.searchParams.get('auth_user_id')).toBe('eq.' + userId);
      return respond(route, saved);
    }
    if (url.pathname === '/rest/v1/rpc/save_tux_menu_customer_address_v1') {
      const p = request.postDataJSON();
      expect(p).toMatchObject({
        p_expected_revision: 0,
        p_address: 'Edited detected street',
        p_building_number: '22',
        p_apartment_number: '5',
        p_landmark: 'Blue gate',
        p_latitude: 29.97,
        p_longitude: 31.25,
      });
      const result = {
        id: p.p_id,
        auth_user_id: userId,
        address: p.p_address,
        building_number: p.p_building_number,
        apartment_number: p.p_apartment_number,
        landmark: p.p_landmark,
        latitude: p.p_latitude,
        longitude: p.p_longitude,
        revision: 1,
      };
      saved.push(result);
      return respond(route, result);
    }
    return respond(route, {}, 404);
  });
  await page.route('https://catalog.test/**', (route) =>
    respond(route, {
      ...catalog,
      ordering: { ...catalog.ordering, fulfillmentPreferences: ['PICKUP', 'DELIVERY'] },
    }),
  );
  await page.route('https://geocode.test/**', (route) => {
    const url = new URL(route.request().url());
    expect([...url.searchParams.keys()].sort()).toEqual(['lat', 'lon']);
    expect(route.request().headers().authorization).toBeUndefined();
    return respond(route, {
      address: 'Detected street',
      features: [{ properties: { formatted: 'Detected street' } }],
    });
  });
  await page.route('https://orders.test/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return respond(route, {});
    const body = route.request().postDataJSON();
    if (body.action === 'TRACK_ORDER')
      return respond(route, {
        schemaVersion: 1,
        orderNumber: 'ON-9',
        status: 'OUT_FOR_DELIVERY',
        updatedAt: now,
        fulfillmentPreference: 'DELIVERY',
      });
    expect(route.request().headers().authorization).toBe('Bearer ' + jwt);
    if (body.action === 'QUOTE_DELIVERY') {
      quotes.push(body);
      expect(body.shopId).toBe(shop);
      expect(body.items).toHaveLength(1);
      expect(body).not.toHaveProperty('customer');
      expect(body).not.toHaveProperty('deliveryLocation');
      expect(body).not.toHaveProperty('feeMinor');
      expect(saved.some((r) => r.id === body.deliveryAddressId)).toBe(true);
      if (body.deliveryAddressId === first && delayA)
        await new Promise((r) => setTimeout(r, delayA));
      const fee = feeOverride ?? (body.deliveryAddressId === first ? 2500 : 3500);
      try {
        await respond(route, {
          schemaVersion: 1,
          deliveryAddressId: body.deliveryAddressId,
          deliveryAddressRevision: body.deliveryAddressRevision,
          zoneId,
          zoneName: body.deliveryAddressId === first ? 'Zone A' : 'Zone B',
          feeMinor: fee,
          itemsSubtotalMinor: 18000,
          serviceChargeMinor: 0,
          taxMinor: 0,
          totalMinor: 18000 + fee,
          allowedPaymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
        });
      } catch {
        /* superseded quote aborted */
      }
      return;
    }
    orders.push(body);
    if (rejectNext && body.fulfillmentPreference === 'DELIVERY') {
      rejectNext = false;
      feeOverride = 4500;
      return respond(route, { schemaVersion: 1, error: { code: 'delivery_quote_changed' } }, 409);
    }
    return respond(
      route,
      {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000009',
        status: 'PENDING',
        orderNumber: 'ON-9',
        trackingToken: 'c'.repeat(64),
      },
      202,
    );
  });
  return {
    quotes,
    orders,
    get blockedAuthorityReads() {
      return blockedAuthorityReads;
    },
    holdAuthority: () => {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      authorityHold = { wait, release };
    },
    releaseAuthority: () => {
      authorityHold?.release();
      authorityHold = null;
    },
    delayFirst: (ms: number) => {
      delayA = ms;
    },
    rejectNext: () => {
      rejectNext = true;
    },
  };
}
async function checkout(page: Page) {
  await page.goto('/account');
  const a = page.getByRole('region', { name: 'Customer account' });
  await a.getByLabel('Email', { exact: true }).fill(user.email);
  await a.getByLabel('Password', { exact: true }).fill('fixture-password');
  await a.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'My account' })).toBeVisible();
  await page.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
  await page.getByRole('button', { name: 'Add · EGP 180' }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  return page.getByRole('dialog', { name: 'Checkout' });
}
test('guest cannot select delivery; account selects saved addresses and only latest authoritative quote is submitted', async ({
  page,
}) => {
  const f = await fixture(page, [row(first, 'First Street'), row(second, 'Second Street', 2)]);
  const bag = await checkout(page);
  await expect(bag.getByRole('button', { name: 'Delivery', exact: true })).toHaveCount(0);
  await bag.getByRole('button', { name: /Use my account/ }).click();
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await expect(bag.getByRole('heading', { name: 'Saved addresses' })).toBeVisible();
  f.delayFirst(500);
  await bag.getByRole('button', { name: /First Street/ }).click();
  await bag.getByRole('button', { name: /Second Street/ }).click();
  await expect(bag.getByText('Zone B · Delivery EGP 35')).toBeVisible();
  await page.waitForTimeout(600);
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toHaveCount(0);
  await expect(bag.getByRole('button', { name: 'Place order · EGP 215' })).toBeDisabled();
  await bag.getByRole('button', { name: 'Split payment', exact: true }).click();
  await bag.getByLabel('Cash amount (EGP)').fill('115');
  await bag.getByLabel('InstaPay amount (EGP)').fill('100');
  await bag.getByRole('button', { name: 'Place order · EGP 215' }).click();
  await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
  expect(f.orders).toHaveLength(1);
  expect(f.orders[0]).toMatchObject({
    fulfillmentPreference: 'DELIVERY',
    deliveryAddressId: second,
    deliveryAddressRevision: 2,
    deliveryQuote: { zoneId, feeMinor: 3500 },
    customer: { name: 'Delivery customer', phone: '01012345678', address: null },
    quotedTotalMinor: 21500,
    paymentAllocations: [
      { method: 'CASH', amountMinor: 11500 },
      { method: 'INSTAPAY', amountMinor: 10000 },
    ],
  });
  expect(f.orders[0]).not.toHaveProperty('deliveryLocation');
});
test('no saved address prompts create using four fields and editable GPS result', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
  const f = await fixture(page, []);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: /Use my account/ }).click();
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await expect(
    bag.getByText('Add an address to see if delivery is available at your location.'),
  ).toBeVisible();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  await bag.getByLabel('Building number').fill('22');
  await bag.getByLabel(/Apartment number/).fill('5');
  await bag.getByLabel(/Landmark/).fill('Blue gate');
  await bag.getByRole('button', { name: 'Save and use address' }).click();
  await expect(bag.getByRole('button', { name: /Edited detected street/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(bag.getByText('Zone B · Delivery EGP 35')).toBeVisible();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(bag.getByRole('button', { name: 'Place order · EGP 215' })).toBeEnabled();
  expect(f.orders).toHaveLength(0);
});
test('requires explicit review of updated fee before sending a fresh order', async ({ page }) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: /Use my account/ }).click();
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: /First Street/ }).click();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  f.rejectNext();
  await bag.getByRole('button', { name: 'Place order · EGP 205' }).click();
  await expect(
    bag.getByText('Your updated delivery fee is EGP 45 and total is EGP 225.'),
  ).toBeVisible();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(bag.getByRole('button', { name: 'Place order · EGP 225' })).toBeDisabled();
  expect(f.orders).toHaveLength(1);
  await bag.getByRole('button', { name: 'Confirm updated delivery quote' }).click();
  await bag.getByRole('button', { name: 'Place order · EGP 225' }).click();
  await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
  expect(f.orders).toHaveLength(2);
  expect(f.orders[0]?.idempotencyKey).not.toEqual(f.orders[1]?.idempotencyKey);
  expect(f.orders[1]).toMatchObject({
    deliveryQuote: { zoneId, feeMinor: 4500 },
    quotedTotalMinor: 22500,
    paymentAllocations: [{ method: 'CASH', amountMinor: 22500 }],
  });
});

test('stalled account verification during a delivery quote times out and can retry safely', async ({
  page,
}) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: /Use my account/ }).click();
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await page.clock.install();
  f.holdAuthority();
  try {
    await bag.getByRole('button', { name: /First Street/ }).click();
    await expect.poll(() => f.blockedAuthorityReads).toBeGreaterThan(0);
    await expect(bag.getByText('Checking delivery availability and fee…')).toBeVisible();
    await page.clock.fastForward(15_500);
    await expect(bag.getByRole('button', { name: 'Retry delivery quote' })).toBeVisible();
    expect(f.quotes).toHaveLength(0);
    expect(f.orders).toHaveLength(0);
    f.releaseAuthority();
    await bag.getByRole('button', { name: 'Retry delivery quote' }).click();
    await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
    expect(f.quotes).toHaveLength(1);
  } finally {
    f.releaseAuthority();
  }
});

test('stalled account verification before placement releases the lock and sends nothing until retry', async ({
  page,
}) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: /Use my account/ }).click();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.clock.install();
  f.holdAuthority();
  try {
    await bag.getByRole('button', { name: /^Place order/ }).click();
    await expect.poll(() => f.blockedAuthorityReads).toBeGreaterThan(0);
    await expect(bag.getByRole('button', { name: 'Placing order…' })).toBeVisible();
    await page.clock.fastForward(15_500);
    await expect(
      bag.getByText('Sign in again using the account you selected. No new order was sent.'),
    ).toBeVisible();
    expect(f.orders).toHaveLength(0);
    f.releaseAuthority();
    await bag.getByRole('button', { name: /^Place order/ }).click();
    await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
    expect(f.orders).toHaveLength(1);
  } finally {
    f.releaseAuthority();
  }
});
