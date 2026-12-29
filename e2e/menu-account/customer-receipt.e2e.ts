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

test('customer receipt actual Menu UI: approved-only, printer design, pending/paid, subject isolation', async ({
  page,
}, info) => {
  let profile: { user_id: string; name: string; contact_number: string } | null = null;
  let historyRequests = 0;
  let profileWrites = 0;
  let signupMetadata: Record<string, unknown> = {};
  let signupUsesContactDetails = false;
  let signedOut = false;
  let receiptReads = 0;
  let holdReceipt = false;
  let releaseReceipt: (() => void) | undefined;
  let delayedReceiptSettled = false;
  let paid = false;
  let stallAuth: 'initial' | 'reverify' | null = null;
  let stallAfterReceiptReads = 0;
  let releaseStalledAuth: (() => void) | undefined;
  let stalledAuthCount = 0;
  const accountOrders: unknown[] = [];
  const unexpected: string[] = [];
  const respond = async (route: Route, value: unknown, status = 200) => {
    if (route.request().method() !== 'OPTIONS') await qaDelay();
    return route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
      },
    });
  };
  await page.route('https://customer-auth.test/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (method === 'OPTIONS') return respond(route, {});
    if (url.pathname === '/auth/v1/signup') {
      signupMetadata = request.postDataJSON().data ?? {};
      if (signupUsesContactDetails)
        expect(signupMetadata).toEqual({
          tux_name: 'Test Customer',
          tux_contact_number: '01012345678',
        });
      return respond(route, { ...user, email_confirmed_at: null });
    }
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);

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
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      if (
        stallAuth === 'initial' ||
        (stallAuth === 'reverify' && receiptReads > stallAfterReceiptReads)
      ) {
        stallAuth = null;
        stalledAuthCount++;
        await new Promise<void>((resolve) => {
          releaseStalledAuth = resolve;
        });
      }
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
    if (
      [
        '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v1',
        '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v2',
      ].includes(url.pathname)
    ) {
      expect(request.headers()['authorization']).toBe('Bearer ' + jwt);
      receiptReads++;
      const delayed = holdReceipt;
      if (delayed) {
        holdReceipt = false;
        await new Promise<void>((resolve) => {
          releaseReceipt = resolve;
        });
      }
      const requestId = request.postDataJSON().p_request_id;
      if (requestId) expect(requestId).toBe('90000000-0000-4000-8000-000000000001');
      const number = requestId ? 'ON-5' : request.postDataJSON().p_order_number;
      expect(['ON-4', 'ON-5']).toContain(number);
      const result = respond(route, {
        schemaVersion: 1,
        ...(requestId ? { requestId } : {}),
        orderNumber: number,
        status: paid ? 'DONE' : 'ACTIVE',
        order: {
          displayOrderLabel: number,
          operatorName: 'Worker',
          createdAt: now,
          fulfillment: { behavior: 'TAKE_AWAY', orderTypeLabel: 'Pickup', delivery: null },
          onlineCustomer: { name: 'Test Customer', normalizedPhone: '01012345678' },
          items: [
            {
              productName: 'Double Smash Burger',
              quantity: 1,
              unitPriceMinor: 16000,
              modifiers: [{ label: 'Extra cheese', quantity: 1, unitPriceMinor: 2000 }],
              comboBeverages: [],
              itemNote: null,
            },
          ],
          orderNote: null,
          itemsSubtotalMinor: 18000,
          totalMinor: 18000,
          discountMinor: 0,
          deliveryFeeMinor: 0,
          onlinePaymentIntent: paid
            ? null
            : {
                paymentAllocations: [
                  { method: 'CASH', amountMinor: 10000 },
                  { method: 'INSTAPAY', amountMinor: 8000 },
                ],
              },
          payments: paid
            ? [
                {
                  method: { label: 'Cash' },
                  allocatedMinor: 18000,
                  receivedMinor: 20000,
                  changeMinor: 2000,
                },
              ]
            : [],
        },
      });
      if (!delayed) return result;
      await result.catch(() => undefined);
      delayedReceiptSettled = true;
      return;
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
  await page.clock.install();
  await page.goto('/account');
  const account = page.getByRole('region', { name: 'Customer account' });
  await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('account-sign-in.png') });
  await account.getByRole('button', { name: 'Create account' }).click();
  signupUsesContactDetails = await account.getByLabel('Your name', { exact: true }).isVisible();
  if (signupUsesContactDetails) {
    await account.getByLabel('Your name', { exact: true }).fill('Test Customer');
    await account.getByLabel('Contact number', { exact: true }).fill('+20 1012345678');
  }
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
  if (!signupUsesContactDetails) {
    await expect(account.getByRole('heading', { name: 'Your contact details' })).toBeVisible();
    await account.getByLabel('Your name').fill('Test Customer');
    await account.getByLabel('Contact number').fill('+20 1012345678');
    await account.getByRole('button', { name: 'Save profile' }).click();
  }
  await expect(account.getByRole('heading', { name: 'My account' })).toBeVisible();
  await expect(account.getByText('01012345678')).toBeVisible();
  await account.getByRole('link', { name: 'View order history' }).click();
  await expect(account.getByText('Ready for pickup')).toBeVisible();
  await expect(account.getByText('ON-4')).toBeVisible();
  await expect(account.getByText('Sorry, the kitchen is closed.', { exact: true })).toBeVisible();
  expect(profileWrites).toBe(1);
  await expect(account.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(1);
  const receiptDialog = page.getByRole('dialog', { name: 'Order receipt' });
  const button = account.getByRole('button', { name: 'View receipt', exact: true });
  // Both initial and post-response authoritative auth reads can hang.
  // Browser's actual 15s timeout must unblock UI, never reveal stale receipt.
  for (const phase of ['initial', 'reverify'] as const) {
    const previousStalls = stalledAuthCount;
    const previousReads = receiptReads;
    stallAfterReceiptReads = receiptReads;
    stallAuth = phase;
    await button.click();
    await expect.poll(() => stalledAuthCount).toBe(previousStalls + 1);
    expect(receiptReads).toBe(previousReads + (phase === 'reverify' ? 1 : 0));
    await expect(receiptDialog.getByRole('status')).toHaveText('Loading receipt…');
    await page.clock.fastForward(15100);
    await expect(receiptDialog.getByRole('alert')).toHaveText(
      'Could not load your receipt. Please try again.',
    );
    await expect(receiptDialog.getByRole('status')).toHaveCount(0);
    await expect(page.locator('iframe[title="TUX thermal receipt"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('receipt-' + phase + '-timeout.png') });
    // A real user may close, then the delayed auth reply can arrive; neither
    // old receipt data nor the loading state may be resurrected.
    await receiptDialog.getByRole('button', { name: 'Close receipt' }).click();
    await expect(receiptDialog).not.toBeVisible();
    releaseStalledAuth?.();
    await expect(page.locator('iframe[title="TUX thermal receipt"]')).toHaveCount(0);
  }
  await button.click();
  await expect(receiptDialog).toBeVisible();
  const thermal = page.frameLocator('iframe[title="TUX thermal receipt"]');
  await expect(thermal.getByText('Requested payment (unpaid)', { exact: true })).toBeVisible();
  await expect(thermal.getByText('Paid by', { exact: true })).toHaveCount(0);
  await expect(thermal.getByAltText('TUX logo')).toBeVisible();
  await expect(thermal.getByAltText('Menu QR')).toBeVisible();
  await expect(thermal.getByText('Double Smash Burger', { exact: true })).toBeVisible();
  // The customer only sees a responsive digital document, never a printer
  // dialog, paper width chooser or print action.
  await expect(receiptDialog.getByLabel('Paper width')).toHaveCount(0);
  await expect(receiptDialog.getByRole('combobox')).toHaveCount(0);
  await expect(receiptDialog.getByRole('button', { name: /print|download/i })).toHaveCount(0);
  for (const [width, height] of [
    [320, 740],
    [390, 844],
    [1440, 960],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        thermal.locator('.receipt').evaluate((el) => ({
          viewport: el.ownerDocument.documentElement.clientWidth,
          content: el.ownerDocument.documentElement.scrollWidth,
          receipt: Math.round(el.getBoundingClientRect().width),
        })),
      )
      .toMatchObject({ receipt: expect.any(Number) });
    const metrics = await thermal.locator('.receipt').evaluate((el) => ({
      viewport: el.ownerDocument.documentElement.clientWidth,
      content: el.ownerDocument.documentElement.scrollWidth,
      receipt: Math.round(el.getBoundingClientRect().width),
    }));
    expect(metrics.content).toBeLessThanOrEqual(metrics.viewport + 1);
    expect(metrics.receipt).toBeLessThanOrEqual(metrics.viewport);
    expect(metrics.receipt).toBeGreaterThanOrEqual(Math.min(metrics.viewport - 20, 400));
    await expect(thermal.getByAltText('Menu QR')).toBeVisible();
    await page.screenshot({ path: info.outputPath('digital-receipt-' + width + '.png') });
    // Footer and QR remain reachable inside the scrollable receipt.
    await thermal.getByAltText('Menu QR').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('digital-receipt-footer-' + width + '.png') });
    await thermal.getByAltText('TUX logo').scrollIntoViewIfNeeded();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await receiptDialog.getByRole('button', { name: 'Close receipt' }).click();
  await expect(receiptDialog).not.toBeVisible();
  await expect(page.locator('iframe[title="TUX thermal receipt"]')).toHaveCount(0);
  paid = true;
  await account.getByRole('button', { name: 'View receipt', exact: true }).click();
  await expect(thermal.getByText('Paid by', { exact: true })).toBeVisible();
  await expect(thermal.getByText('Requested payment (unpaid)', { exact: true })).toHaveCount(0);
  await expect(
    thermal
      .locator('.totals .row')
      .filter({ hasText: 'Change' })
      .getByText('E£20.00', { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('account-receipt-paid.png') });
  await receiptDialog.getByRole('button', { name: 'Close receipt' }).click();

  expect(historyRequests).toBeGreaterThan(0);
  await account.getByRole('link', { name: 'Back to my account' }).click();
  await account.getByRole('button', { name: 'Edit', exact: true }).click();
  await account.getByLabel('Your name').fill('Changed name');
  await account.getByRole('button', { name: 'Save profile' }).click();
  await expect(account.getByText('Changed name')).toBeVisible();
  expect(profileWrites).toBe(2);
  await page.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
  await page.getByRole('button', { name: 'Add · EGP 180' }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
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
  paid = false;
  await page.getByRole('button', { name: 'Track your order' }).click();
  await expect(page.getByText('ON-5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View receipt', exact: true }).click();
  await expect(thermal.getByText('Requested payment (unpaid)', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('tracking-receipt.png') });
  await receiptDialog.getByRole('button', { name: 'Close receipt' }).click();

  await page.getByRole('link', { name: 'My account', exact: true }).click();
  await account.getByRole('link', { name: 'View order history' }).click();
  holdReceipt = true;
  await account.getByRole('button', { name: 'View receipt', exact: true }).click();
  await expect.poll(() => Boolean(releaseReceipt)).toBe(true);
  await expect(receiptDialog.getByRole('status')).toHaveText('Loading receipt…');
  await receiptDialog.getByRole('button', { name: 'Close receipt' }).click();
  await account.getByRole('link', { name: 'Back to my account' }).click();
  await account.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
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
  releaseReceipt?.();
  await expect.poll(() => delayedReceiptSettled).toBe(true);
  await expect(page.locator('iframe[title="TUX thermal receipt"]')).toHaveCount(0);
  await expect(account.getByText('ON-4')).toHaveCount(0);
  await expect(account.getByText('Test Customer', { exact: true })).toHaveCount(0);

  await expect(account.getByText('Sorry, the kitchen is closed.', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Track order', exact: true }).click();
  await expect(page.getByText('No orders tracked on this device', { exact: true })).toBeVisible();
  await expect(page.getByText('ON-5', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
  expect(receiptReads).toBe(5);
  expect(unexpected).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
// Isolated benchmark only. Explicit fixture response delay, not live API latency.
const qaLatency = Number(process.env['TUX_QA_LATENCY'] || '0');
const qaDelay = () => new Promise<void>((resolve) => setTimeout(resolve, qaLatency));
test.beforeEach(async ({ page }, info) => {
  if (qaLatency) test.setTimeout(120_000);
  const started = Date.now();
  const requests = new Map<string, number>();
  const network: Array<{ endpoint: string; elapsedMs: number; status: number }> = [];
  page.on('request', (r) => {
    if (r.url().startsWith('https://') && !r.url().includes('tiles.test')) {
      const u = new URL(r.url());
      const endpoint = r.method() + ' ' + u.host + u.pathname;
      requests.set(endpoint, (requests.get(endpoint) ?? 0) + 1);
    }
  });
  page.on('response', (r) => {
    if (r.url().startsWith('https://') && !r.url().includes('tiles.test')) {
      const u = new URL(r.url());
      network.push({ endpoint: r.request().method() + ' ' + u.host + u.pathname, elapsedMs: Date.now() - started, status: r.status() });
    }
  });
  info.attachments.push({ name: 'perf-marker', contentType: 'text/plain', body: Buffer.from(String(started)) });
  page.once('close', () => console.log('PERF_FEATURE', JSON.stringify({title:info.title, latencyMs:qaLatency, durationMs:Date.now()-started,requests:Object.fromEntries(requests),network})));
});
