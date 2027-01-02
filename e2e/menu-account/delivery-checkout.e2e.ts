import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';
import { nativeDeliveryFixture } from './realDeliveryNativeFixture';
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
const row = (id: string, address: string, revision = 1, apartmentNumber: string | null = '3') => ({
  id,
  auth_user_id: userId,
  address,
  building_number: '12',
  apartment_number: apartmentNumber,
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
async function fixture(
  page: Page,
  addresses: ReturnType<typeof row>[],
  native?: Awaited<ReturnType<typeof nativeDeliveryFixture>>,
) {
  const quotes: Record<string, unknown>[] = [];
  const orders: Record<string, unknown>[] = [];
  let delayA = 0;
  let feeOverride: number | null = null;
  let rejectNext = false;
  let authorityHold: { wait: Promise<void>; release: () => void } | null = null;
  let blockedAuthorityReads = 0;
  const addressFailures: { status: number; code: string }[] = [];
  let addressSaveRequests = 0;
  const addressReadFailures: Array<number | 'offline'> = [];
  let saveAckHold: { wait: Promise<void>; release: () => void } | null = null;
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
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1') {
      if (native) {
        const body = request.postDataJSON();
        return respond(
          route,
          await native.asCustomer(
            'select public.read_tux_menu_customer_history_v1($1,$2,$3) result',
            [body.p_before_created_at ?? null, body.p_before_id ?? null, body.p_limit ?? 20],
          ),
        );
      }
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    }
    if (native && url.pathname === '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v2')
      return respond(
        route,
        await native.asCustomer(
          'select public.read_tux_menu_customer_thermal_receipt_v2($1) result',
          [request.postDataJSON().p_request_id],
        ),
      );
    if (native && url.pathname === '/rest/v1/rpc/read_tux_menu_customer_order_tracking_v2')
      return respond(
        route,
        await native.asCustomer(
          'select public.read_tux_menu_customer_order_tracking_v2($1) result',
          [request.postDataJSON().p_request_id],
        ),
      );
    if (native && url.pathname === '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v1')
      return respond(
        route,
        await native.asCustomer(
          'select public.read_tux_menu_customer_thermal_receipt_v1($1) result',
          [request.postDataJSON().p_order_number],
        ),
      );
    if (native && url.pathname === '/rest/v1/rpc/read_tux_menu_customer_order_tracking_v1')
      return respond(
        route,
        await native.asCustomer(
          'select public.read_tux_menu_customer_order_tracking_v1($1) result',
          [request.postDataJSON().p_order_number],
        ),
      );
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') {
      expect(url.searchParams.get('auth_user_id')).toBe('eq.' + userId);
      const failure = addressReadFailures.shift();
      if (failure === 'offline') return route.abort('failed');
      if (failure) return respond(route, { code: 'FAILED' }, failure);
      return respond(route, native ? await native.addresses() : saved);
    }
    if (url.pathname === '/rest/v1/rpc/save_tux_menu_customer_address_v1') {
      const p = request.postDataJSON();
      addressSaveRequests++;
      if (native) return respond(route, await native.saveAddress(p));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const failure = addressFailures.shift();
      if (failure) return respond(route, { code: failure.code }, failure.status);
      if (p.p_expected_revision === 1)
        expect(p).toMatchObject({
          p_id: first,
          p_address: 'Legacy street',
          p_building_number: '12',
          p_apartment_number: '5',
        });
      else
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
        revision: p.p_expected_revision + 1,
      };
      const existing = saved.findIndex((address) => address.id === result.id);
      if (existing >= 0) saved.splice(existing, 1, result);
      else saved.push(result);
      if (saveAckHold) await saveAckHold.wait;
      try {
        return await respond(route, result);
      } catch {
        return;
      }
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
    if (native) {
      if (body.action === 'QUOTE_DELIVERY') quotes.push(body);
      else if (body.action !== 'TRACK_ORDER') orders.push(body);
      const response = await native.handle(
        new Request(route.request().url(), {
          method: 'POST',
          headers: route.request().headers(),
          body: JSON.stringify(body),
        }),
      );
      const result = await response.json();
      if (
        body.action !== 'QUOTE_DELIVERY' &&
        body.action !== 'TRACK_ORDER' &&
        response.ok &&
        native.consumeAckLoss()
      )
        return route.abort('failed');
      return respond(route, result, response.status);
    }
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
    failAddressSave: (status: number, code: string) => addressFailures.push({ status, code }),
    get addressSaveRequests() {
      return addressSaveRequests;
    },
    failAddressRead: (status: number | 'offline') => addressReadFailures.push(status),
    get savedAddressCount() {
      return saved.length;
    },
    holdSaveAck: () => {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      saveAckHold = { wait, release };
    },
    releaseSaveAck: () => {
      saveAckHold?.release();
      saveAckHold = null;
    },
    rejectNext: () => {
      rejectNext = true;
    },
    changeFee: (fee: number) => {
      feeOverride = fee;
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
  const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
  await expect(bag.getByRole('button', { name: 'Clear bag' })).toBeVisible();
  await expect(
    bag.getByText('Pickup or delivery with an account. Pay at pickup or delivery.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await expect(checkout.getByLabel('Order note (optional)')).toBeVisible();
  await expect(checkout.locator('#checkout-order-note-hint')).toHaveCount(0);
  return checkout;
}
test('signed-in account automatically selects saved addresses and only latest authoritative quote is submitted', async ({
  page,
}) => {
  const f = await fixture(page, [row(first, 'First Street'), row(second, 'Second Street', 2)]);
  const bag = await checkout(page);
  await expect(bag.getByRole('button', { name: 'Delivery', exact: true })).toBeVisible();
  await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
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
  await expect(bag.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
  await bag.getByLabel('InstaPay amount (EGP)').fill('99');
  await expect(bag.getByLabel('Cash amount (EGP)')).toHaveValue('116');
  await bag.getByLabel('InstaPay amount (EGP)').fill('100');
  await expect(bag.getByLabel('Cash amount (EGP)')).toHaveValue('115');
  // A different address changes the authoritative delivery fee/total, so
  // preserve the last typed InstaPay value and recompute Cash for the new quote.
  await bag.getByRole('button', { name: /First Street/ }).click();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  await bag.getByRole('button', { name: 'Split payment', exact: true }).click();
  await expect(bag.getByLabel('Cash amount (EGP)')).toHaveValue('105');
  await expect(bag.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
  await bag.getByRole('button', { name: /Second Street/ }).click();
  await expect(bag.getByText('Zone B · Delivery EGP 35')).toBeVisible();
  await bag.getByRole('button', { name: 'Split payment', exact: true }).click();
  await expect(bag.getByLabel('Cash amount (EGP)')).toHaveValue('115');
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
test('editing a new delivery address invalidates an existing and in-flight quote until saved or reselected', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: /First Street/ }).click();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(bag.getByRole('button', { name: 'Place order · EGP 205' })).toBeEnabled();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toHaveCount(0);
  await expect(bag.getByRole('button', { name: /First Street/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await bag.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();

  f.delayFirst(1000);
  const oldQuoteCount = f.quotes.length;
  await bag.getByRole('button', { name: /First Street/ }).click();
  await expect.poll(() => f.quotes.length).toBeGreaterThan(oldQuoteCount);
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await page.waitForTimeout(1200);
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toHaveCount(0);
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await expect(
    bag.getByText('Nearby mapped address (approximate). Check your street and building details.'),
  ).toBeVisible();
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  await bag.getByLabel('Building number').fill('22');
  await bag.getByLabel(/Apartment number/).fill('5');
  await bag.getByLabel(/Landmark/).fill('Blue gate');
  let saveRequests = 0;
  page.on('request', (request) => {
    if (request.url().includes('/rpc/save_tux_menu_customer_address_v1')) saveRequests++;
  });
  const save = bag.getByRole('button', { name: 'Save and use address' });
  f.failAddressSave(503, 'XX000');
  await save.dblclick();
  await expect(bag.getByText('Could not save or load your address. Please retry.')).toBeVisible();
  expect(saveRequests).toBe(1);
  await expect(bag.getByLabel('Building number')).toHaveValue('22');
  await expect(bag.getByLabel('Address', { exact: true })).toBeEnabled();
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  f.failAddressSave(500, '40001');
  await save.dblclick();
  await expect(bag.getByRole('button', { name: 'Reload saved addresses' })).toBeVisible();
  expect(saveRequests).toBe(2);
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Edited detected street');
  await expect(save).toBeDisabled();
  await bag.getByRole('button', { name: 'Reload saved addresses' }).click();
  await expect(bag.getByRole('button', { name: /First Street/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  await bag.getByLabel('Building number').fill('22');
  await bag.getByLabel(/Apartment number/).fill('5');
  await bag.getByLabel(/Landmark/).fill('Blue gate');
  await save.dblclick();
  await expect(bag.getByText('Zone B · Delivery EGP 35')).toBeVisible();
  await expect(bag.getByRole('button', { name: /Edited detected street/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(saveRequests).toBe(3);
  expect(f.orders).toHaveLength(0);
});
test('legacy saved address requires apartment before a delivery quote or order', async ({
  page,
}) => {
  // A pre-upgrade pending address may already have committed without apartment.
  // Recovery must not replay it or trap the customer in a disabled draft.
  await page.addInitScript(
    ({ owner, id }) => {
      sessionStorage.setItem('tux-address-draft:v1:' + owner + ':new-id:0', id);
      sessionStorage.setItem(
        'tux-address-draft:v1:' + owner + ':new:0',
        JSON.stringify({
          time: Date.now(),
          draft: {
            address: 'Legacy street',
            buildingNumber: '12',
            apartmentNumber: null,
            landmark: 'Near the bakery',
            latitude: 29.97,
            longitude: 31.25,
            confirmed: true,
            mapOpen: false,
            uncertainSave: true,
          },
        }),
      );
    },
    { owner: userId, id: first },
  );
  const f = await fixture(page, [row(first, 'Legacy street', 1, null)]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: 'Resume address' }).click();
  await bag.getByRole('button', { name: 'Retry save' }).click();
  await expect(
    bag.getByText('This address now needs an apartment number. Reload your saved addresses first.'),
  ).toBeVisible();
  expect(f.addressSaveRequests).toBe(0);
  await bag.getByRole('button', { name: 'Reload saved addresses' }).click();
  const address = bag.getByRole('button', { name: /Legacy street/ });
  await expect(address).toContainText('Apartment number required');
  await address.click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Legacy street');
  await expect(bag.getByLabel('Apartment number', { exact: true })).toHaveValue('');
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  await bag.getByRole('button', { name: 'Save and use address' }).click();
  await expect(bag.getByText('Enter a valid apartment number.')).toBeVisible();
  expect(f.quotes).toHaveLength(0);
  expect(f.addressSaveRequests).toBe(0);
  await bag.getByLabel('Apartment number', { exact: true }).fill('5');
  await bag.getByRole('button', { name: 'Save and use address' }).click();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  expect(f.addressSaveRequests).toBe(1);
  expect(f.savedAddressCount).toBe(1);
  expect(f.quotes.at(-1)).toMatchObject({ deliveryAddressId: first, deliveryAddressRevision: 2 });
});
test('new address cannot send a mutation when the browser denies its durable address journal', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.sessionStorage && key.startsWith('tux-address-draft:v1:'))
        throw new DOMException('Storage denied', 'SecurityError');
      return original.call(this, key, value);
    };
  });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
  const f = await fixture(page, []);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  await bag.getByLabel('Building number').fill('22');
  await bag.getByLabel(/Apartment number/).fill('5');
  await bag.getByLabel(/Landmark/).fill('Blue gate');
  await bag.getByRole('button', { name: 'Save and use address' }).click();
  await expect(
    bag.getByText(
      'Your browser is blocking address storage. Enable it and try again, or choose Pickup.',
    ),
  ).toBeVisible();
  expect(f.addressSaveRequests).toBe(0);
  expect(f.savedAddressCount).toBe(0);
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Edited detected street');
  await expect(bag.getByLabel('Building number')).toBeEnabled();
  await expect(bag.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
  await bag.getByRole('button', { name: 'Cancel', exact: true }).click();
  await bag.getByRole('button', { name: 'Pickup', exact: true }).click();
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(bag.getByRole('button', { name: 'Place order · EGP 180' })).toBeEnabled();
});
test('stalled address authority sends nothing and a lost committed save acknowledgment reconciles exact identity', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
  const f = await fixture(page, []);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  await bag.getByLabel('Building number').fill('22');
  await bag.getByLabel(/Apartment number/).fill('5');
  await bag.getByLabel(/Landmark/).fill('Blue gate');
  await page.clock.install();
  try {
    f.holdAuthority();
    await bag.getByRole('button', { name: 'Save and use address' }).click();
    await expect.poll(() => f.blockedAuthorityReads).toBeGreaterThan(0);
    await page.clock.fastForward(15_500);
    await expect(bag.getByText('Address request timed out. Please retry.')).toBeVisible();
    await expect(bag.getByRole('button', { name: 'Save and use address' })).toBeEnabled();
    await expect(bag.getByLabel('Building number')).toHaveValue('22');
    expect(f.addressSaveRequests).toBe(0);
    f.releaseAuthority();
    await page.clock.fastForward(600);
    expect(f.addressSaveRequests).toBe(0);

    f.holdSaveAck();
    await bag.getByRole('button', { name: 'Save and use address' }).click();
    await expect.poll(() => f.savedAddressCount).toBe(1);
    await page.clock.fastForward(15_500);
    await expect(
      bag.getByText('Could not confirm the save. Retry to check the same address.'),
    ).toBeVisible();
    await expect(bag.getByLabel('Address', { exact: true })).toBeDisabled();
    await expect(bag.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(bag.getByRole('button', { name: 'Retry save' })).toBeEnabled();
    await expect(bag.getByRole('button', { name: /^Place order/ })).toBeDisabled();
    const pending = await page.evaluate(() =>
      Object.entries(sessionStorage)
        .filter(([key]) => key.startsWith('tux-address-draft:v1:') && key.endsWith(':new:0'))
        .map(([, value]) => JSON.parse(value).draft),
    );
    expect(pending).toEqual([
      expect.objectContaining({ address: 'Edited detected street', uncertainSave: true }),
    ]);
    f.holdAuthority();
    const blocked = f.blockedAuthorityReads;
    await bag.getByRole('button', { name: 'Retry save' }).click();
    await expect.poll(() => f.blockedAuthorityReads).toBeGreaterThan(blocked);
    await page.clock.fastForward(15_500);
    await expect(
      bag.getByText('Could not confirm the save. Retry to check the same address.'),
    ).toBeVisible();
    await expect(bag.getByRole('button', { name: 'Retry save' })).toBeEnabled();
    f.releaseAuthority();
    for (const failure of [401, 'offline'] as const) {
      f.failAddressRead(failure);
      await bag.getByRole('button', { name: 'Retry save' }).click();
      await expect(
        bag.getByText('Could not confirm the save. Retry to check the same address.'),
      ).toBeVisible();
      await expect(bag.getByLabel('Building number')).toHaveValue('22');
      expect(f.addressSaveRequests).toBe(1);
    }
    await bag.getByRole('button', { name: 'Retry save' }).click();
    await expect(bag.getByText('Zone B · Delivery EGP 35')).toBeVisible();
    expect(f.addressSaveRequests).toBe(1);
    expect(f.savedAddressCount).toBe(1);
    expect(f.orders).toHaveLength(0);
  } finally {
    f.releaseAuthority();
    f.releaseSaveAck();
  }
});
test('no saved address prompts create using four fields and editable GPS result', async ({
  page,
  context,
}, info) => {
  await page.route('https://tiles.test/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e7e6da"/></svg>',
    }),
  );
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
  const f = await fixture(page, []);
  const reference = { latitude: 29.51, longitude: 31.71 };
  await page.route('https://catalog.test/**', (route) =>
    respond(route, {
      ...catalog,
      shop: { ...catalog.shop, ...reference },
      ordering: { ...catalog.ordering, fulfillmentPreferences: ['PICKUP', 'DELIVERY'] },
    }),
  );
  const bag = await checkout(page);
  await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await expect(
    bag.getByText('Add an address to see if delivery is available at your location.'),
  ).toBeVisible();
  await bag.getByRole('button', { name: 'Create new address' }).click();
  const requiredMarks = bag.locator('.tux-saved-address-form .tux-address-required-mark');
  await expect(requiredMarks).toHaveCount(3);
  for (const mark of await requiredMarks.all()) {
    await expect(mark).toBeVisible();
    await expect(mark).toHaveCSS('color', 'rgb(181, 26, 41)');
  }
  const initialMap = bag.getByRole('group', { name: 'Delivery location map' });
  const expectedTileX = Math.floor(((reference.longitude + 180) / 360) * 2 ** 16);
  await expect(initialMap.locator(`img[src*="/16/${expectedTileX}/"]`).first()).toBeVisible();
  const wheel = await initialMap.evaluate((node) => {
    (document.activeElement as HTMLElement | null)?.blur();
    const unfocused = new WheelEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true });
    node.dispatchEvent(unfocused);
    (node as HTMLElement).focus();
    const focused = new WheelEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true });
    node.dispatchEvent(focused);
    return { unfocused: unfocused.defaultPrevented, focused: focused.defaultPrevented };
  });
  expect(wheel).toEqual({ unfocused: false, focused: true });
  await expect(initialMap.locator('img[src*="/17/"]').first()).toBeVisible();
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
  await bag.getByLabel('Address', { exact: true }).fill('Edited detected street');
  const reverse = page.waitForResponse((response) =>
    response.url().startsWith('https://geocode.test/'),
  );
  await bag.getByRole('button', { name: 'Detect my location' }).click();
  await reverse;
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Edited detected street');
  await expect(bag.getByText('Suggested address:', { exact: false })).toHaveCount(0);
  await bag.getByLabel('Building number').fill('22');
  const map = bag.getByRole('group', { name: 'Delivery location map' });
  await expect(map).toBeVisible();
  const confirm = bag.getByRole('button', { name: 'Confirm location' });
  if (info.project.use.hasTouch) await confirm.tap();
  else await confirm.click();
  await expect(map).toHaveCount(0);
  await expect(bag.getByText('Address confirmed', { exact: true })).toBeVisible();
  await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Edited detected street');
  await expect(bag.getByLabel('Building number')).toHaveValue('22');
  await expect(bag.getByText('Zone B · Delivery EGP 35')).toHaveCount(0);
  await bag.getByRole('button', { name: 'Change location' }).click();
  await expect(map).toBeVisible();
  await confirm.click();
  await expect(map).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('checkout-address-confirmed.png') });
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
test('pre-submit requote catches a changed delivery fee before any order POST', async ({
  page,
}) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const drawer = await checkout(page);
  await drawer.getByRole('button', { name: 'Delivery', exact: true }).click();
  await drawer.getByRole('button', { name: /First Street/ }).click();
  await expect(drawer.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  await drawer.getByRole('button', { name: 'Cash', exact: true }).click();
  f.changeFee(4500);
  await drawer.getByRole('button', { name: 'Place order · EGP 205' }).click();
  await expect(
    drawer.getByText('Your updated delivery fee is EGP 45 and total is EGP 225.'),
  ).toBeVisible();
  expect(f.orders).toHaveLength(0);
  await expect(drawer.getByRole('button', { name: 'Place order · EGP 225' })).toBeDisabled();
  await drawer.getByRole('button', { name: 'Confirm updated total' }).click();
  await drawer.getByRole('button', { name: 'Cash', exact: true }).click();
  await drawer.getByRole('button', { name: 'Place order · EGP 225' }).click();
  await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
  expect(f.orders).toHaveLength(1);
  expect(f.orders[0]).toMatchObject({ quotedTotalMinor: 22500, deliveryQuote: { feeMinor: 4500 } });
});

test('requires explicit review of updated fee before sending a fresh order', async ({ page }) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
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
  await bag.getByRole('button', { name: 'Confirm updated total' }).click();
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
  await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await page.clock.install();
  f.holdAuthority();
  try {
    await bag.getByRole('button', { name: /First Street/ }).click();
    await expect.poll(() => f.blockedAuthorityReads).toBeGreaterThan(0);
    await expect(bag.getByText('Checking delivery availability and fee…')).toBeVisible();
    await page.clock.fastForward(15_500);
    await expect(bag.getByRole('button', { name: 'Check delivery again' })).toBeVisible();
    expect(f.quotes).toHaveLength(0);
    expect(f.orders).toHaveLength(0);
    f.releaseAuthority();
    await bag.getByRole('button', { name: 'Check delivery again' }).click();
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
  await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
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

test('Native PostgreSQL + actual Edge: delivery race rejects, exact committed lost ACK replays once and reaches Operations', async ({
  page,
}) => {
  test.skip(
    !process.env.TUX_DELIVERY_NATIVE_DATABASE_URL || !process.env.TUX_DELIVERY_PG_MODULE,
    'Requires isolated native delivery runner',
  );
  const native = await nativeDeliveryFixture({
    shop,
    userId,
    token: jwt,
    addressId: first,
    productId: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
    productName: 'Native Burger',
  });
  try {
    const f = await fixture(page, [], native);
    const bag = await checkout(page);
    await expect(bag.getByRole('button', { name: 'Delivery', exact: true })).toBeVisible();
    await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
    await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
    await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
    await bag.getByRole('button', { name: /Native First Street/ }).click();
    await expect(bag.getByText('Native Zone · Delivery EGP 25')).toBeVisible();
    await bag.getByRole('button', { name: 'Cash', exact: true }).click();
    // Change the real Owner zone after Edge reads its version but before the
    // protected PostgreSQL INSERT. This is the deterministic race window.
    native.beforeNextInsert(() => native.changeZone(4500));
    await bag.getByRole('button', { name: 'Place order · EGP 205' }).click();
    await expect(
      bag.getByText('Your updated delivery fee is EGP 45 and total is EGP 225.'),
    ).toBeVisible();
    expect(await native.pending()).toHaveLength(0);
    expect(f.orders).toHaveLength(1);
    await bag.getByRole('button', { name: 'Split payment', exact: true }).click();
    await bag.getByLabel('Cash amount (EGP)').fill('115');
    await expect(bag.getByLabel('InstaPay amount (EGP)')).toHaveValue('110');
    await expect(bag.getByRole('button', { name: 'Place order · EGP 225' })).toBeDisabled();
    await bag.getByRole('button', { name: 'Confirm updated total' }).click();
    // Persist the order but discard its HTTP response, then replay the same key.
    native.loseNextAck();
    await bag.getByRole('button', { name: 'Place order · EGP 225' }).click();
    await expect(bag.getByText(/could not place your order or confirm its receipt/i)).toBeVisible();
    const committed = await native.pending();
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      customer_auth_user_id: userId,
      delivery_address: 'Native First Street, Building 12, Apartment 3, Near the bakery',
      delivery_fee_minor: 4500,
      requested_total_minor: 22500,
      payment_allocations: [
        { method: 'CASH', amountMinor: 11500 },
        { method: 'INSTAPAY', amountMinor: 11000 },
      ],
    });
    expect(f.orders).toHaveLength(2);
    // Cached old quote is stale after another Owner change, but committed
    // idempotency receipts remain valid and must replay before re-quoting.
    await native.changeZone(5000, false);
    await bag.getByRole('button', { name: 'Retry previous order' }).click();
    await expect(page.getByText(/^ON-\d+$/).first()).toBeVisible();
    expect(f.orders).toHaveLength(3);
    expect(f.orders[1]?.idempotencyKey).toBe(f.orders[2]?.idempotencyKey);
    expect(f.orders[0]?.idempotencyKey).not.toBe(f.orders[1]?.idempotencyKey);
    expect(await native.pending()).toEqual(committed);
    const inbox = await native.operationInbox();
    expect(inbox).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: committed[0]?.id,
          fulfillmentPreference: 'DELIVERY',
          requestedTotalMinor: 22500,
          paymentAllocations: [
            { method: 'CASH', amountMinor: 11500 },
            { method: 'INSTAPAY', amountMinor: 11000 },
          ],
        }),
      ]),
    );
    expect(await native.lookupPrevious('01012345678')).toMatchObject({ status: 'NO_MATCH' });
    const paymentCount = await native.q<{ count: string }>(
      'select count(*) from public.payments where shop_id=$1',
      [shop],
    );
    expect(Number(paymentCount.rows[0]?.count)).toBe(0);
    // The exact committed browser order now enters the real Operations
    // canonical claim/materialization path, retaining its historic fee even
    // though the live zone was disabled and repriced.
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.locator('.status-label')).toHaveText('Submitted');
    const order = await native.acceptDelivery(String(committed[0]?.id));
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('Approved');
    await page.getByRole('button', { name: 'View receipt', exact: true }).click();
    const thermal = page.frameLocator('iframe[title="TUX thermal receipt"]');
    await expect(thermal.getByText('Requested payment (unpaid)', { exact: true })).toBeVisible();
    await expect(thermal.getByText('Native Burger', { exact: true })).toBeVisible();
    await expect(thermal.getByText('Paid by', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close receipt' }).click();
    await order.dispatch();
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('In delivery');
    expect(
      Number(
        (
          await native.q<{ count: string }>(
            'select count(*) from public.payments where shop_id=$1',
            [shop],
          )
        ).rows[0]?.count,
      ),
    ).toBe(0);
    await order.settle();
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('Delivered');
    await page.getByRole('button', { name: 'View receipt', exact: true }).click();
    await expect(thermal.getByText('Paid by', { exact: true })).toBeVisible();
    await expect(thermal.getByText('Native Burger', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close receipt' }).click();
    const paid = await native.q<{ count: string; total: string }>(
      'select count(*) count,sum(allocated_minor) total from public.payments where order_id=$1',
      [order.orderId],
    );
    expect(paid.rows[0]).toMatchObject({ count: '2', total: '22500' });
    const finance = await native.q<{ total: string }>(
      "select sum(amount_minor) total from public.finance_movements where shop_id=$1 and source_kind='PAYMENT'",
      [shop],
    );
    expect(finance.rows[0]?.total).toBe('22500');
    expect(await native.adminAccount()).toMatchObject({
      id: userId,
      orderCount: 1,
      orders: [
        {
          orderId: order.orderId,
          orderNumber: order.orderNumber,
          status: 'DELIVERED',
          totalMinor: 22500,
        },
      ],
    });
    expect(
      await native.adminOrderReference(String(committed[0]?.id), order.orderId, order.orderNumber),
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ acceptedOrderId: order.orderId })]),
    );
    await page.goto('/account/orders');
    await expect(page.getByText(order.orderNumber, { exact: true })).toBeVisible();
    await expect(page.getByText('Delivered', { exact: true })).toBeVisible();
    // A collected delivery can later be returned. Keep the two original
    // immutable tender rows, reverse recognition exactly once, and withhold a
    // misleading paid receipt from the now-returned customer order.
    await page.goto('/track-order?order=' + order.orderNumber);
    await expect(page.locator('.status-label')).toHaveText('Delivered');
    await order.returnFailed('Returned after delivery');
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('Order returned');
    await expect(page.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
    expect(
      await native.asCustomer(
        'select public.read_tux_menu_customer_thermal_receipt_v1($1) result',
        [order.orderNumber],
      ),
    ).toBeNull();
    expect(
      (
        await native.q<{ count: string; total: string }>(
          'select count(*) count,sum(allocated_minor) total from public.payments where order_id=$1',
          [order.orderId],
        )
      ).rows[0],
    ).toMatchObject({ count: '2', total: '22500' });
    expect(
      (
        await native.q<{ total: string }>(
          "select sum(amount_minor) total from public.finance_movements where shop_id=$1 and source_kind in ('PAYMENT','ONLINE_PICKUP_SETTLEMENT')",
          [shop],
        )
      ).rows[0]?.total,
    ).toBe('0');
    expect(
      (
        await native.q<{ count: string }>(
          "select count(*) from public.expenses where order_id=$1 and kind='DELIVERY_FAILED'",
          [order.orderId],
        )
      ).rows[0]?.count,
    ).toBe('1');
    expect(await native.dayReport()).toMatchObject({ grossOrderTotalMinor: 0 });
    expect(await native.adminAccount()).toMatchObject({
      orders: [{ orderId: order.orderId, status: 'RETURNED', totalMinor: 22500 }],
    });
  } finally {
    await native.close();
  }
});

test('Native PostgreSQL + actual Edge: address GPS fields, stale revision, out-of-zone, Cash rejection and no tender', async ({
  page,
  context,
}) => {
  test.skip(
    !process.env.TUX_DELIVERY_NATIVE_DATABASE_URL || !process.env.TUX_DELIVERY_PG_MODULE,
    'Requires isolated native delivery runner',
  );
  const native = await nativeDeliveryFixture({
    shop,
    userId,
    token: jwt,
    addressId: first,
    productId: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
    productName: 'Native Burger',
  });
  try {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 29.97, longitude: 31.25 });
    await fixture(page, [], native);
    const bag = await checkout(page);
    await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
    await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
    await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
    await bag.getByRole('button', { name: 'Create new address' }).click();
    await bag.getByRole('button', { name: 'Detect my location' }).click();
    await expect(bag.getByLabel('Address', { exact: true })).toHaveValue('Detected street');
    await bag.getByLabel('Address', { exact: true }).fill('Native GPS Street');
    await bag.getByLabel('Building number').fill('22');
    await bag.getByLabel(/Apartment number/).fill('5');
    await bag.getByLabel(/Landmark/).fill('Blue gate');
    await bag.getByRole('button', { name: 'Save and use address' }).click();
    await expect(bag.getByText('Native Zone · Delivery EGP 25')).toBeVisible();
    const saved = (await native.addresses()).find((a) => a.address === 'Native GPS Street')!;
    expect(saved).toMatchObject({
      auth_user_id: userId,
      building_number: '22',
      apartment_number: '5',
      landmark: 'Blue gate',
      latitude: 29.97,
      longitude: 31.25,
      revision: 1,
    });
    await native.saveAddress({
      p_id: saved.id,
      p_expected_revision: saved.revision,
      p_address: 'Changed outside zone',
      p_building_number: '22',
      p_apartment_number: '5',
      p_landmark: 'Blue gate',
      p_latitude: 30.3,
      p_longitude: 31.8,
    });
    await bag.getByRole('button', { name: 'Cash', exact: true }).click();
    await bag.getByRole('button', { name: 'Place order · EGP 205' }).click();
    await expect(
      bag.getByText('Select your saved address again before placing your order.'),
    ).toBeVisible();
    await bag.getByRole('button', { name: /Changed outside zone/ }).click();
    await expect(bag.getByText('Sorry, we don’t deliver to this address yet.')).toBeVisible();
    expect(await native.pending()).toHaveLength(0);
    await bag.getByRole('button', { name: /Native First Street/ }).click();
    await expect(bag.getByText('Native Zone · Delivery EGP 25')).toBeVisible();
    await bag.getByRole('button', { name: 'Cash', exact: true }).click();
    await bag.getByRole('button', { name: 'Place order · EGP 205' }).click();
    await expect(page.getByText(/^ON-\d+$/).first()).toBeVisible();
    const requests = await native.pending();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      payment_allocations: [{ method: 'CASH', amountMinor: 20500 }],
      status: 'PENDING',
    });
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.locator('.status-label')).toHaveText('Submitted');
    await native.rejectDelivery(String(requests[0]?.id), 'Kitchen cannot deliver this order');
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('Order rejected');
    await expect(
      page.getByText('Kitchen cannot deliver this order', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
    expect(await native.pending()).toHaveLength(1);
    for (const table of ['orders', 'payments', 'inventory_movements', 'finance_movements'])
      expect(
        (
          await native.q<{ count: string }>(
            `select count(*) from public.${table} where shop_id=$1`,
            [shop],
          )
        ).rows[0]?.count,
      ).toBe('0');
    expect(await native.adminAccount()).toMatchObject({
      orders: [{ status: 'REJECTED', totalMinor: null }],
    });
  } finally {
    await native.close();
  }
});
test('Native PostgreSQL + actual Edge: InstaPay delivery fails after dispatch without posting tender', async ({
  page,
}) => {
  test.skip(
    !process.env.TUX_DELIVERY_NATIVE_DATABASE_URL || !process.env.TUX_DELIVERY_PG_MODULE,
    'Requires isolated native delivery runner',
  );
  const native = await nativeDeliveryFixture({
    shop,
    userId,
    token: jwt,
    addressId: first,
    productId: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
    productName: 'Native Burger',
  });
  try {
    await fixture(page, [], native);
    const bag = await checkout(page);
    await expect(bag.getByText('Ordering with your account', { exact: true })).toBeVisible();
    await expect(bag.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
    await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
    await bag.getByRole('button', { name: /Native First Street/ }).click();
    await expect(bag.getByText('Native Zone · Delivery EGP 25')).toBeVisible();
    await bag.getByRole('button', { name: 'InstaPay', exact: true }).click();
    await bag.getByRole('button', { name: 'Place order · EGP 205' }).click();
    await expect(page.getByText(/^ON-\d+$/).first()).toBeVisible();
    const requests = await native.pending();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      payment_allocations: [{ method: 'INSTAPAY', amountMinor: 20500 }],
    });
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.locator('.status-label')).toHaveText('Submitted');
    const order = await native.acceptDelivery(String(requests[0]?.id));
    await order.dispatch();
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('In delivery');
    await order.returnFailed('Customer refused delivery');
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.locator('.status-label')).toHaveText('Order returned');
    await expect(page.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
    expect(
      (
        await native.q<{ count: string }>(
          'select count(*) from public.payments where order_id=$1',
          [order.orderId],
        )
      ).rows[0]?.count,
    ).toBe('0');
    expect(
      (
        await native.q<{ count: string }>(
          "select count(*) from public.finance_movements where shop_id=$1 and source_kind in ('PAYMENT','ONLINE_PICKUP_SETTLEMENT')",
          [shop],
        )
      ).rows[0]?.count,
    ).toBe('0');
    expect(
      (
        await native.q<{ count: string }>(
          "select count(*) from public.expenses where order_id=$1 and kind='DELIVERY_FAILED'",
          [order.orderId],
        )
      ).rows[0]?.count,
    ).toBe('1');
    expect(await native.dayReport()).toMatchObject({ grossOrderTotalMinor: 0 });
    expect(await native.adminAccount()).toMatchObject({
      orders: [{ orderId: order.orderId, status: 'RETURNED', totalMinor: 20500 }],
    });
  } finally {
    await native.close();
  }
});
test('Native PostgreSQL + actual Edge: guest checkout is pickup-only and creates no account ownership', async ({
  page,
}) => {
  test.skip(
    !process.env.TUX_DELIVERY_NATIVE_DATABASE_URL || !process.env.TUX_DELIVERY_PG_MODULE,
    'Requires isolated native delivery runner',
  );
  const native = await nativeDeliveryFixture({
    shop,
    userId,
    token: jwt,
    addressId: first,
    productId: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
    productName: 'Native Burger',
  });
  try {
    const f = await fixture(page, [], native);
    await page.goto('/order-now');
    await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
    await page.getByRole('button', { name: 'Add · EGP 180' }).click();
    await page.getByRole('button', { name: 'View bag' }).click();
    await page.getByRole('button', { name: /^Checkout ·/ }).click();
    const bag = page.getByRole('dialog', { name: 'Checkout' });
    await expect(bag.getByRole('button', { name: 'Delivery', exact: true })).toHaveCount(0);
    await bag.getByPlaceholder('Full name').fill('Guest Native');
    await bag.getByLabel('Contact number').fill('01012345678');
    await bag.getByRole('button', { name: 'Cash', exact: true }).click();
    await bag.getByRole('button', { name: 'Place order · EGP 180' }).click();
    await expect(page.getByText(/^ON-\d+$/).first()).toBeVisible();
    expect(f.orders).toHaveLength(1);
    expect(f.orders[0]).toMatchObject({
      fulfillmentPreference: 'PICKUP',
      customer: { name: 'Guest Native', phone: '01012345678', address: null },
      paymentAllocations: [{ method: 'CASH', amountMinor: 18000 }],
    });
    expect(f.orders[0]).not.toHaveProperty('deliveryAddressId');
    const requests = await native.pending();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      customer_auth_user_id: null,
      delivery_address: null,
      delivery_fee_minor: null,
      requested_total_minor: 18000,
    });
    expect(await native.adminAccount()).toMatchObject({ orderCount: 0, orders: [] });
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.locator('.status-label')).toHaveText('Submitted');
    await expect(page.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
  } finally {
    await native.close();
  }
});

test('signed-out customer checks out as guest without an explicit mode choice and cannot deliver', async ({
  page,
}) => {
  await fixture(page, [row(first, 'First Street')]);
  const sent: unknown[] = [];
  await page.route('https://orders.test/**', async (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = route.request().postDataJSON();
    expect(route.request().headers().authorization).toBeUndefined();
    sent.push(body);
    return route.fulfill({
      status: 202,
      headers,
      json: {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000009',
        status: 'PENDING',
        orderNumber: 'ON-9',
        trackingToken: 'c'.repeat(64),
      },
    });
  });
  await page.goto('/menu');
  await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
  await page.getByRole('button', { name: 'Add · EGP 180' }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const bag = page.getByRole('dialog', { name: 'Checkout' });
  const signIn = bag.getByRole('button', { name: 'Sign in or create account' });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveCSS('background-color', 'rgb(28, 28, 28)');
  await expect(signIn).toHaveCSS('color', 'rgb(255, 255, 255)');
  for (const id of ['checkout-customer-name', 'checkout-customer-phone']) {
    const mark = bag.locator(`label[for="${id}"] .v14-cart-required-mark`);
    await expect(mark).toHaveText('*');
    await expect(mark).toHaveCSS('color', 'rgb(181, 26, 41)');
    await expect(bag.locator(`#${id}`)).toHaveAttribute('aria-required', 'true');
  }
  await expect(bag.locator('label[for="checkout-order-note"] .v14-cart-required-mark')).toHaveCount(
    0,
  );
  await expect(bag.getByRole('button', { name: 'Continue as guest' })).toHaveCount(0);
  await expect(bag.getByRole('button', { name: 'Delivery', exact: true })).toHaveCount(0);
  await expect(bag.getByLabel('Your name')).toHaveValue('');
  await bag.getByLabel('Your name').fill('Guest customer');
  await bag.getByLabel('Contact number').fill('01012345678');
  await bag.getByRole('button', { name: 'Cash', exact: true }).click();
  await bag.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    fulfillmentPreference: 'PICKUP',
    customer: { name: 'Guest customer', phone: '01012345678' },
  });
});

test('background catalog recheck retains the same delivery address and displayed fee while requiring a fresh quote', async ({
  page,
}, info) => {
  const f = await fixture(page, [row(first, 'First Street')]);
  const bag = await checkout(page);
  await bag.getByRole('button', { name: 'Delivery', exact: true }).click();
  await bag.getByRole('button', { name: /First Street/ }).click();
  await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
  await bag.getByRole('button', { name: 'Split payment', exact: true }).click();
  await bag.getByLabel('Cash amount (EGP)').fill('105');
  await expect(bag.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
  let started = false,
    release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  let reads = 0;
  await page.route('https://catalog.test/**', async (route) => {
    ++reads;
    started = true;
    await held;
    await respond(route, {
      ...catalog,
      ordering: { ...catalog.ordering, fulfillmentPreferences: ['PICKUP', 'DELIVERY'] },
    });
  });
  try {
    await page.waitForTimeout(600);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => started).toBe(true);
    await bag.screenshot({ path: info.outputPath('delivery-held-catalog.png') });
    await expect(bag.getByRole('button', { name: /First Street/ })).toBeVisible();
    await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
    await expect(bag.getByRole('button', { name: 'Place order · EGP 205' })).toBeDisabled();
    await expect(bag.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
    const quoteCount = f.quotes.length;
    f.delayFirst(1500);
    release();
    await expect.poll(() => f.quotes.length).toBe(quoteCount + 1);
    await expect(bag.getByText('Zone A · Delivery EGP 25')).toBeVisible();
    await expect(bag.getByRole('button', { name: 'Place order · EGP 205' })).toBeDisabled();
    await expect(bag.getByRole('button', { name: 'Place order · EGP 205' })).toBeEnabled();
    expect(f.quotes.length).toBe(quoteCount + 1);
    expect(f.orders).toHaveLength(0);
    expect(reads).toBe(1);
  } finally {
    release();
  }
});
