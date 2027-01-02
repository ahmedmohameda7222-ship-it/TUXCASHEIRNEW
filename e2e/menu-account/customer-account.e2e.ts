import { expect, test, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

const uid = 'c3300000-0000-4000-8000-000000000001';
const email = 'fixture@example.invalid';
const secondUid = 'c3300000-0000-4000-8000-000000000002';
const secondEmail = 'second@example.invalid';
const now = '2026-12-27T15:00:00Z';
const user = {
  id: uid,
  aud: 'authenticated',
  role: 'authenticated',
  email,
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
      sub: uid,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]
    .map((value) => Buffer.from(value).toString('base64url'))
    .join('.') + '.fixture';

const secondUser = { ...user, id: secondUid, email: secondEmail };
const secondJwt =
  [
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    JSON.stringify({
      sub: secondUid,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]
    .map((value) => Buffer.from(value).toString('base64url'))
    .join('.') + '.fixture';

test('actual Menu customer flow: registration, confirmed login, profile and isolated history', async ({
  page,
}, info) => {
  const latencyMs = Number(process.env['TUX_MENU_ACCOUNT_LATENCY_MS'] ?? '0');
  if (latencyMs) test.setTimeout(120_000);
  let profile: { user_id: string; name: string; contact_number: string } | null = null;
  let historyRequests = 0;
  let profileWrites = 0;
  let rejectNextProfileSave = false;
  let holdPostProfileRead = false;
  let postProfileVerification = 0;
  let releasePostProfileRead = () => {};
  const postProfileReadGate = new Promise<void>((resolve) => {
    releasePostProfileRead = resolve;
  });
  let signupMetadata: Record<string, unknown> = {};
  let saved: Record<string, unknown>[] = [];
  let addressSaveRequests = 0;
  let holdAddressSaveAck = false;
  let releaseAddressSaveAck!: () => void;
  const addressSaveAck = new Promise<void>((resolve) => {
    releaseAddressSaveAck = resolve;
  });
  let failNextAddressSave = false;
  let conflictNextAddressSave = false;
  let failNextAddressRead = false;
  let holdAddressReads = false;
  let staleReadSeen = false;
  let staleReadDelivered = false;
  let freshReadSeen = false;
  let removalSeen = false;
  let removalConfirmed = false;
  let releaseStale!: () => void;
  let releaseFresh!: () => void;
  let releaseRemoval!: () => void;
  const staleGate = new Promise<void>((resolve) => {
    releaseStale = resolve;
  });
  const freshGate = new Promise<void>((resolve) => {
    releaseFresh = resolve;
  });
  const removalGate = new Promise<void>((resolve) => {
    releaseRemoval = resolve;
  });
  let passwordChanges = 0;
  let resetRequests = 0;
  let signedOut = false;
  const accountOrders: unknown[] = [];
  const unexpected: string[] = [];
  const respond = async (route: Route, value: unknown, status = 200) => {
    if (latencyMs && route.request().method() !== 'OPTIONS')
      await new Promise<void>((resolve) => setTimeout(resolve, latencyMs));
    return route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, OPTIONS',
      },
    });
  };
  const directGeoapify = process.env.TEST_GEOAPIFY_BROWSER === '1';
  let reverseRequests = 0;
  let providerUnavailable = false;
  await page.route('https://api.geoapify.com/**', async (route) => {
    reverseRequests++;
    const url = new URL(route.request().url());
    expect(url.pathname).toBe('/v1/geocode/reverse');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lat: '29.95',
      lon: '31.25',
      type: 'street',
      lang: 'en',
      limit: '5',
      apiKey: 'fixture-geoapify',
    });
    const headers = await route.request().allHeaders();
    expect(headers.referer).toBe('http://127.0.0.1:4179/');
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    return respond(
      route,
      {
        features: [
          {
            properties: {
              country_code: 'eg',
              result_type: 'building',
              formatted: '0 Wrong Compound',
              distance: 285,
            },
          },
          {
            properties: {
              country_code: 'eg',
              result_type: 'street',
              street: 'Fixture Cairo Street',
              distance: 14,
              rank: { confidence_street_level: 0.91 },
            },
          },
        ],
      },
      providerUnavailable ? 429 : 200,
    );
  });
  let failTiles = true;
  let slowTiles = false;
  await page.route(
    directGeoapify ? 'https://maps.geoapify.com/**' : 'https://tiles.test/**',
    async (route) => {
      if (directGeoapify)
        expect((await route.request().allHeaders()).referer).toBe('http://127.0.0.1:4179/');
      // A failure in an overscan tile must not block confirmation; deny all
      // tiles here to deterministically exercise visible-tile failure.
      if (failTiles)
        return route.fulfill({
          status: 404,
          headers: { 'cache-control': 'no-store' },
          body: 'not found',
        });
      if (slowTiles) await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        headers: { 'cache-control': 'no-store' },
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e7e6da"/></svg>',
      });
    },
  );
  await page.route('https://customer-auth.test/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (method === 'OPTIONS') return respond(route, {});
    if (url.pathname === '/auth/v1/signup') {
      signupMetadata = request.postDataJSON().data;
      expect(signupMetadata).toEqual({
        tux_name: 'Test Customer',
        tux_contact_number: '01012345678',
      });
      return respond(route, { ...user, email_confirmed_at: null });
    }
    if (url.pathname === '/auth/v1/recover') {
      resetRequests++;
      return respond(route, {});
    }
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') {
      if (failNextAddressRead) {
        failNextAddressRead = false;
        return respond(route, { code: 'XX000' }, 503);
      }
      const snapshot = request.headers()['authorization'] === 'Bearer ' + jwt ? saved : [];
      if (holdAddressReads && !staleReadSeen && snapshot.some((row) => row.revision === 3)) {
        staleReadSeen = true;
        await staleGate;
        await respond(route, snapshot);
        staleReadDelivered = true;
        return;
      }
      if (holdAddressReads && removalConfirmed) {
        freshReadSeen = true;
        await freshGate;
      }
      return respond(route, snapshot);
    }
    if (url.pathname === '/rest/v1/rpc/save_tux_menu_customer_address_v1') {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      const p = request.postDataJSON();
      addressSaveRequests++;
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (failNextAddressSave) {
        failNextAddressSave = false;
        return respond(route, { code: 'XX000' }, 500);
      }
      if (conflictNextAddressSave) {
        conflictNextAddressSave = false;
        saved = saved.map((row) => ({ ...row, revision: 2, apartment_number: '7' }));
        return respond(route, { code: '40001' }, 409);
      }
      const row = {
        id: p.p_id,
        auth_user_id: uid,
        revision: p.p_expected_revision + 1,
        address: p.p_address,
        building_number: p.p_building_number,
        apartment_number: p.p_apartment_number,
        landmark: p.p_landmark,
        latitude: p.p_latitude,
        longitude: p.p_longitude,
      };
      saved = [row, ...saved.filter((r) => r.id !== row.id)];
      if (holdAddressSaveAck) await addressSaveAck;
      try {
        return await respond(route, row);
      } catch {
        return;
      }
    }
    if (url.pathname === '/rest/v1/rpc/remove_tux_menu_customer_address_v1') {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      removalSeen = true;
      if (holdAddressReads) await removalGate;
      saved = saved.filter((r) => r.id !== request.postDataJSON().p_id);
      removalConfirmed = true;
      return respond(route, null);
    }
    if (
      url.pathname === '/auth/v1/token' &&
      url.searchParams.get('grant_type') === 'password' &&
      request.postDataJSON().email === secondEmail
    ) {
      return respond(route, {
        access_token: secondJwt,
        refresh_token: 'fixture-refresh-second',
        token_type: 'bearer',
        expires_in: 3600,
        user: secondUser,
      });
    }
    if (request.headers()['authorization'] === 'Bearer ' + secondJwt) {
      if (url.pathname === '/auth/v1/user') return respond(route, secondUser);
      if (url.pathname === '/rest/v1/menu_customer_profiles')
        return respond(route, [
          { user_id: secondUid, name: 'Second customer', contact_number: '01098765432' },
        ]);
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
        return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      return respond(route, {
        access_token: jwt,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user,
      });
    }
    if (url.pathname === '/auth/v1/user') {
      if (method === 'GET' && profileWrites === 2 && holdPostProfileRead) {
        ++postProfileVerification;
        await postProfileReadGate;
      }
      if (method === 'PUT') {
        const p = request.postDataJSON();
        if (p.current_password !== 'example-fixture-password')
          return respond(route, { message: 'Invalid current password' }, 400);
        expect(p.password).toBe('new-fixture-password');
        passwordChanges++;
      }
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      return respond(route, { ...user, user_metadata: signupMetadata });
    }
    if (url.pathname === '/auth/v1/logout') {
      signedOut = true;
      return respond(route, {});
    }
    if (url.pathname === '/rest/v1/menu_customer_profiles') {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      if (method === 'GET') return respond(route, profile ? [profile] : []);
      if (method === 'POST' || method === 'PATCH') {
        if (rejectNextProfileSave) {
          rejectNextProfileSave = false;
          return respond(route, { message: 'fixture failure' }, 500);
        }
        profileWrites++;
        const body = request.postDataJSON();
        expect(Object.keys(body).sort()).toEqual(['contact_number', 'name']);
        if (method === 'PATCH') expect(url.searchParams.get('user_id')).toBe('eq.' + uid);
        profile = { user_id: uid, name: body.name, contact_number: body.contact_number };
        return respond(route, [profile]);
      }
    }
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_order_tracking_v2') {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      expect(request.postDataJSON()).toEqual({
        p_request_id: '90000000-0000-4000-8000-000000000001',
      });
      return respond(route, {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000001',
        createdAt: now,
        updatedAt: now,
        orderNumber: 'ON-5',
        status: 'READY_FOR_PICKUP',
      });
    }
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1') {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      historyRequests++;
      return respond(route, {
        schemaVersion: 1,
        orders: [
          {
            orderNumber: 'ON-4',
            status: 'READY_FOR_PICKUP',
            createdAt: now,
            updatedAt: now,
            estimatedItemsSubtotalMinor: 19000,
            items: [{ productName: 'Double', quantity: 1 }],
          },
          {
            orderNumber: 'ON-6',
            status: 'REJECTED',
            createdAt: now,
            updatedAt: now,
            estimatedItemsSubtotalMinor: 12000,
            items: [],
            rejectionReason: 'Sorry, the kitchen is closed.',
          },
        ],
        nextCursor: null,
      });
    }
    unexpected.push(method + ' ' + url.pathname);
    return respond(route, {}, 404);
  });
  await page.route('https://catalog.test/**', (route) => respond(route, catalog));
  await page.route('https://orders.test/**', (route) => {
    if (route.request().method() === 'OPTIONS') return respond(route, {});
    const requestBody = route.request().postDataJSON();
    if (requestBody.action === 'TRACK_ORDER') {
      expect(route.request().headers().authorization).toBeUndefined();
      expect(requestBody.trackingToken).toBe('b'.repeat(64));
      return respond(route, {
        schemaVersion: 1,
        orderNumber: 'ON-5',
        status: 'READY_FOR_PICKUP',
        updatedAt: now,
      });
    }
    expect(route.request().headers().authorization).toBe('Bearer ' + jwt);
    accountOrders.push(requestBody);
    return respond(
      route,
      {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000001',
        status: 'PENDING',
        orderNumber: 'ON-5',
        trackingToken: 'b'.repeat(64),
      },
      202,
    );
  });
  await page.goto('/account');
  const account = page.getByRole('region', { name: 'Customer account' });
  await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(account.getByRole('link', { name: 'Back to menu' })).toHaveCount(0);
  await expect(account.getByRole('link', { name: 'Continue as guest' })).toHaveCount(1);
  const signIn = account.getByRole('button', { name: 'Sign in', exact: true });
  const forgot = account.getByRole('button', { name: 'Forgot password?' });
  const create = account.getByRole('button', { name: 'Create account', exact: true });
  const guest = account.getByRole('link', { name: 'Continue as guest' });
  const passwordBox = await account.getByLabel('Password', { exact: true }).boundingBox();
  const forgotBox = await forgot.boundingBox();
  const signInBox = await signIn.boundingBox();
  expect(forgotBox!.y).toBeGreaterThanOrEqual(passwordBox!.y + passwordBox!.height);
  expect(forgotBox!.y + forgotBox!.height).toBeLessThanOrEqual(signInBox!.y);
  await expect(signIn).toHaveClass('tux-account-primary');
  await expect(create).toHaveClass('tux-account-outline');
  await expect(
    account.locator('form').getByRole('link', { name: 'Continue as guest' }),
  ).toHaveCount(0);
  await expect(guest).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'My account' }),
  ).toHaveAttribute('aria-current', 'page');
  await page.screenshot({ path: info.outputPath('account-sign-in.png') });
  await account.getByRole('button', { name: 'Forgot password?' }).click();
  await expect(
    account.getByText('Enter your account email to receive a password reset link.'),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('account-reset.png'), fullPage: true });
  await account.getByLabel('Email', { exact: true }).fill(email);
  await account.getByRole('button', { name: 'Send reset link' }).click();
  await expect(
    account.getByText('If the email belongs to an account', { exact: false }),
  ).toBeVisible();
  expect(resetRequests).toBe(1);
  await account.getByRole('button', { name: 'Back to sign in' }).click();
  await account.getByRole('button', { name: 'Create account' }).click();
  await expect(account.getByRole('button', { name: 'Forgot password?' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('account-signup.png'), fullPage: true });
  await account.getByLabel('Your name').fill('Test Customer');
  await account.getByLabel('Contact number').fill('+20 1012345678');
  await account.getByLabel('Email', { exact: true }).fill(email);
  await account.getByLabel('Password', { exact: true }).fill('example-fixture-password');
  await account.getByLabel('Confirm password', { exact: true }).fill('example-fixture-password');
  await account.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(account.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(account.getByText(email, { exact: true })).toBeVisible();
  // Fixture simulates confirmed user returned by authoritative Auth /user;
  // this does not assert real delivery or email confirmation.
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await account.getByLabel('Email', { exact: true }).fill(email);
  await account.getByLabel('Password', { exact: true }).fill('example-fixture-password');
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(account.getByRole('heading', { name: 'My account' })).toBeVisible();
  await account.getByRole('link', { name: 'View order history' }).click();
  await expect(account.getByRole('heading', { name: 'Order history' })).toBeVisible();
  await expect(account.getByText('Ready for pickup')).toBeVisible();
  await expect(account.getByText('ON-4')).toBeVisible();
  await expect(account.getByText('Sorry, the kitchen is closed.', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('account-history.png') });
  expect(historyRequests).toBeGreaterThan(0);
  await account.getByRole('link', { name: 'Back to my account' }).click();
  await expect(account.getByText('01012345678')).toBeVisible();
  expect(profileWrites).toBe(1);
  await account.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(account.getByRole('button', { name: 'Sign out', exact: true })).toHaveCSS(
    'background-color',
    'rgb(36, 36, 36)',
  );
  await account.getByLabel('Your name').fill('Changed name');
  rejectNextProfileSave = true;
  await account.getByRole('button', { name: 'Save profile' }).click();
  await expect(account.getByText('Could not save your profile. Please try again.')).toBeVisible();
  await expect(account.getByLabel('Your name')).toHaveValue('Changed name');
  expect(profileWrites).toBe(1);
  holdPostProfileRead = true;
  await account.getByRole('button', { name: 'Save profile' }).click();
  try {
    await expect.poll(() => profileWrites).toBe(2);
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('profile-confirmed-save.png') });
    await expect(account.getByText('Changed name')).toBeVisible();
    // Returning from edit mounts SavedAddresses, which makes one necessary
    // same-owner verified read. That must not restart full account loading.
    await expect(account.getByText('Checking your account…', { exact: true })).toHaveCount(0);
    expect(postProfileVerification).toBe(1);
  } finally {
    holdPostProfileRead = false;
    releasePostProfileRead();
  }
  expect(profileWrites).toBe(2);
  await account.getByRole('button', { name: 'Change password' }).click();
  await page.screenshot({ path: info.outputPath('account-change-password.png'), fullPage: true });
  await account.getByLabel('Current password', { exact: true }).fill('wrong-password');
  await account.getByRole('button', { name: 'Show current password' }).click();
  await expect(account.getByLabel('Current password', { exact: true })).toHaveAttribute(
    'type',
    'text',
  );
  await expect(account.getByLabel('New password', { exact: true })).toHaveAttribute(
    'type',
    'password',
  );
  await account.getByRole('button', { name: 'Hide current password' }).click();
  await account.getByLabel('New password', { exact: true }).fill('new-fixture-password');
  await account.getByLabel('Confirm password', { exact: true }).fill('new-fixture-password');
  await account.getByRole('button', { name: 'Update password' }).click();
  await expect(
    account.getByText('Could not change your password.', { exact: false }),
  ).toBeVisible();
  await account.getByLabel('Current password', { exact: true }).fill('example-fixture-password');
  await account.getByRole('button', { name: 'Update password' }).click();
  await expect(account.getByText('Your password has been updated.')).toBeVisible();
  expect(passwordChanges).toBe(1);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 29.95, longitude: 31.25 });
  await account.getByRole('button', { name: 'Create new address' }).click();
  await account.getByLabel('Address', { exact: true }).fill('Test Street');
  await account.getByLabel('Building number').fill('12');
  await account.getByLabel('Apartment number').fill('2');
  await page.reload();
  await account.getByRole('button', { name: 'Resume address' }).click();
  await expect(account.getByLabel('Building number')).toHaveValue('12');
  await expect(account.getByLabel('Address', { exact: true })).toHaveValue('Test Street');

  await expect(account.getByText('Map unavailable.', { exact: false })).toBeVisible();
  await expect(account.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await account.getByRole('group', { name: 'Delivery location map' }).click({ force: true });
  await account.getByRole('button', { name: 'Save address' }).click();
  await expect(
    account.getByText('Detect your location or place the delivery pin first.'),
  ).toBeVisible();
  expect(saved).toHaveLength(0);
  failTiles = false;
  slowTiles = true;
  await account.getByRole('button', { name: 'Retry map' }).click();
  await expect(account.getByText('Loading map…')).toBeVisible();
  await expect(account.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await expect(account.getByRole('button', { name: 'Confirm location' })).toBeEnabled();
  slowTiles = false;

  if (directGeoapify) {
    await expect(
      account.getByRole('button', { name: 'Detect my location' }),
    ).toHaveAccessibleDescription('Coordinates are sent to Geoapify to suggest your address.');
    await expect(
      account.getByRole('link', { name: 'Powered by Geoapify', exact: true }),
    ).toBeVisible();
    await expect(
      account.getByRole('link', { name: '© OpenStreetMap contributors', exact: true }).first(),
    ).toBeVisible();
    await expect(
      account.getByText('Your name, contact number and entered address details', { exact: false }),
    ).toHaveCount(0);
    expect(reverseRequests).toBe(0);
    await account.getByLabel('Address', { exact: true }).clear();
  }
  await account.getByRole('button', { name: 'Detect my location' }).click();
  await expect(account.getByText('Delivery location detected.', { exact: false })).toBeVisible();
  if (directGeoapify) {
    await expect(account.getByLabel('Address', { exact: true })).toHaveValue(
      'Fixture Cairo Street',
    );
    await account.getByLabel('Address', { exact: true }).fill('Test Street');
    expect(reverseRequests).toBe(1);
    providerUnavailable = true;
    await account.getByRole('button', { name: 'Detect my location' }).click();
    await expect(
      account.getByText('No reliable nearby street was found.', { exact: false }),
    ).toBeVisible();
    await expect(account.getByLabel('Address', { exact: true })).toHaveValue('Test Street');
    expect(reverseRequests).toBe(2);
    await expect(
      account.getByRole('button', { name: 'Try location again shortly' }),
    ).toBeDisabled();
  }
  const map = account.getByRole('group', { name: 'Delivery location map' });
  await expect(map).toBeVisible();
  expect((await map.boundingBox())?.height).toBeGreaterThanOrEqual(280);
  await map.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('account-location-map.png') });
  await expect(account.getByRole('button', { name: 'Move map north' })).toHaveCount(0);
  if (!directGeoapify) {
    await map.scrollIntoViewIfNeeded();
    const box = await map.boundingBox();
    if (!box) throw Error('Map missing');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 15, { steps: 5 });
    await page.mouse.up();
    await account.getByRole('button', { name: 'Save address' }).click();
    await expect(account.getByText('Confirm your location on the map first.')).toBeVisible();
    await account.getByRole('button', { name: 'Detect my location' }).click();
  }
  await expect(account.getByRole('button', { name: 'Confirm location' })).toBeEnabled();
  await account.getByRole('button', { name: 'Confirm location' }).click();
  await expect(map).toHaveCount(0);
  await expect(account.getByText('Address confirmed', { exact: true })).toBeVisible();
  await expect(account.getByLabel('Address', { exact: true })).toHaveValue('Test Street');
  expect(saved).toHaveLength(0);
  await page.reload();
  await account.getByRole('button', { name: 'Resume address' }).click();
  await expect(map).toHaveCount(0);
  await expect(account.getByRole('button', { name: 'Change location' })).toBeVisible();
  await account.getByRole('button', { name: 'Change location' }).click();
  await expect(map).toBeVisible();
  await account.getByRole('button', { name: 'Confirm location' }).click();
  await expect(map).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('account-address-editor.png'), fullPage: true });
  await expect(account.getByText('Address confirmed', { exact: true })).toBeVisible();
  failNextAddressSave = true;
  await account.getByRole('button', { name: 'Save address' }).dblclick();
  await expect(
    account.getByText('Could not save or load your address. Please retry.'),
  ).toBeVisible();
  expect(addressSaveRequests).toBe(1);
  expect(saved).toHaveLength(0);
  await expect(account.getByLabel('Building number')).toHaveValue('12');
  await expect(account.getByLabel('Address', { exact: true })).toBeEnabled();
  await account.getByRole('button', { name: 'Save address' }).dblclick();
  await expect(account.getByText('Test Street')).toBeVisible();
  expect(addressSaveRequests).toBe(2);
  const savedAddress = saved[0];
  if (!savedAddress) throw new Error('Expected a saved address after confirmation.');
  expect(savedAddress.latitude).toBeCloseTo(29.95, 5);
  expect(savedAddress.longitude).toBeCloseTo(31.25, 5);
  await account.getByRole('button', { name: 'Edit address' }).click();
  await account.getByLabel('Apartment number').fill('5');
  conflictNextAddressSave = true;
  await account.getByRole('button', { name: 'Save address' }).click();
  await expect(
    account.getByText('Address changed. Refresh your saved addresses and try again.'),
  ).toBeVisible();
  await expect(account.getByLabel('Apartment number')).toHaveValue('5');
  await expect(account.getByRole('button', { name: 'Reload saved addresses' })).toBeVisible();
  failNextAddressRead = true;
  await account.getByRole('button', { name: 'Reload saved addresses' }).click();
  await expect(
    account.getByText('Could not reload your saved addresses. Your unsaved edits are still here.'),
  ).toBeVisible();
  await expect(account.getByLabel('Apartment number')).toHaveValue('5');
  await account.getByRole('button', { name: 'Reload saved addresses' }).click();
  await expect(account.getByText('Building 12, apartment 7')).toBeVisible();
  await account.getByRole('button', { name: 'Edit address' }).click();
  await expect(account.getByLabel('Apartment number')).toHaveValue('7');
  await account.getByLabel('Apartment number').fill('3');
  holdAddressReads = true;
  await account.getByRole('button', { name: 'Save address' }).click();
  await expect(account.getByText('Building 12, apartment 3')).toBeVisible();
  await account.getByRole('heading', { name: 'Saved addresses' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('account-saved-address.png'), fullPage: true });
  try {
    await expect.poll(() => staleReadSeen).toBe(true);
    await account.getByRole('button', { name: 'Remove address' }).click();
    await account.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => removalSeen).toBe(true);
    // Keep the address visible until the authoritative mutation is confirmed.
    await expect(account.getByText('Building 12, apartment 3')).toBeVisible();
    const confirmStarted = Date.now();
    releaseRemoval();
    // The local view should reflect confirmed removal even while revalidation is still pending.
    await expect(account.getByText('No saved addresses yet.', { exact: false })).toBeVisible();
    console.log('CONFIRMED_ADDRESS_REMOVAL_MS', Date.now() - confirmStarted);
    await expect.poll(() => freshReadSeen).toBe(true);
    releaseStale();
    await expect.poll(() => staleReadDelivered).toBe(true);
    await expect(account.getByText('Building 12, apartment 3')).toHaveCount(0);
    await expect(account.getByText('No saved addresses yet.', { exact: false })).toBeVisible();
  } finally {
    holdAddressReads = false;
    releaseRemoval();
    releaseStale();
    releaseFresh();
  }
  await page.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
  await page.getByRole('button', { name: 'Add · EGP 180' }).click();
  // Adding a product now awaits the shared cart lock; wait for its completed
  // UI transition instead of treating a momentarily absent mobile bag as desktop.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const viewBag = page.getByRole('button', { name: 'View bag' });
  await expect(viewBag).toBeVisible();
  await viewBag.click();
  await expect(page.getByRole('dialog', { name: 'Your bag', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await expect(checkout.getByRole('heading', { name: 'Order as' })).toHaveCount(0);
  await expect(checkout.getByText('No account needed', { exact: true })).toHaveCount(0);
  await expect(checkout.getByRole('button', { name: /Continue as guest/ })).toHaveCount(0);
  await expect(checkout.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(checkout.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
  await expect(checkout.getByLabel('Your name')).toHaveValue('Changed name');
  await expect(checkout.getByLabel('Contact number')).toHaveValue('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.screenshot({ path: info.outputPath('account-checkout.png') });
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(page.getByText('ON-5', { exact: true })).toBeVisible();
  expect(accountOrders).toHaveLength(1);
  expect(accountOrders[0]).toMatchObject({
    customer: { name: 'Changed name', phone: '01012345678' },
    paymentPreference: 'CASH',
    quotedTotalMinor: 18000,
    paymentAllocations: [{ method: 'CASH', amountMinor: 18000 }],
  });
  expect(
    await page.evaluate(() => localStorage.getItem('tux-tracked-orders-v1') ?? ''),
  ).not.toContain('b'.repeat(64));
  await expect(
    page.getByRole('button', { name: `Contact ${catalog.shop.displayName} on WhatsApp` }),
  ).toBeVisible();
  await expect(page.getByText('Continue on WhatsApp')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('account-confirmation.png') });
  await page.getByRole('button', { name: 'Track your order' }).click();
  await expect(page.locator('.status-label')).toBeVisible();
  await expect(page.getByText('Home /', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('account-tracking.png'), fullPage: true });
  await expect(page.getByText('ON-5', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'My account', exact: true }).click();
  // A committed but unacknowledged private address must never survive an account switch
  // as another customer's editable draft.
  await account.getByRole('button', { name: 'Create new address' }).click();
  await account.getByLabel('Address', { exact: true }).fill('Private address fixture');
  await account.getByLabel('Building number').fill('11');
  await account.getByLabel('Apartment number').fill('1');
  await account.getByRole('button', { name: 'Detect my location' }).click();
  await expect(account.getByText('Delivery location detected.', { exact: false })).toBeVisible();
  await page.clock.install();
  holdAddressSaveAck = true;
  try {
    await account.getByRole('button', { name: 'Save address' }).click();
    await expect.poll(() => saved.length).toBe(1);
    await page.clock.fastForward(15_500);
    await expect(account.getByRole('button', { name: 'Retry save' })).toBeEnabled();
    await expect(account.getByLabel('Address', { exact: true })).toHaveValue(
      'Private address fixture',
    );
    await account.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(
      await page.evaluate(() =>
        Object.entries(sessionStorage).filter(([key]) => key.startsWith('tux-address-draft:v1:')),
      ),
    ).toEqual([]);
  } finally {
    releaseAddressSaveAck();
  }
  await expect(account.getByText('Private address fixture')).toHaveCount(0);
  await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(account.getByRole('link', { name: 'Back to menu' })).toHaveCount(0);
  await expect(account.getByRole('link', { name: 'Continue as guest' })).toHaveCount(1);
  await expect(account.getByText('ON-4')).toHaveCount(0);
  await expect(account.getByText('Sorry, the kitchen is closed.', { exact: true })).toHaveCount(0);
  expect(signedOut).toBe(true);
  await page.getByRole('link', { name: 'Track order', exact: true }).click();
  await expect(page.getByText('No orders tracked on this device', { exact: true })).toBeVisible();
  await expect(page.getByText('ON-5', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'My account', exact: true }).click();
  await account.getByLabel('Email', { exact: true }).fill(secondEmail);
  await account.getByLabel('Password', { exact: true }).fill('example-fixture-password');
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(account.getByText('Second customer')).toBeVisible();
  await expect(account.getByText('Sorry, the kitchen is closed.', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Track order', exact: true }).click();
  await expect(page.getByText('No orders tracked on this device', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View my orders' })).toBeVisible();
  await expect(page.getByText('ON-5', { exact: true })).toHaveCount(0);
  expect(unexpected).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
});
