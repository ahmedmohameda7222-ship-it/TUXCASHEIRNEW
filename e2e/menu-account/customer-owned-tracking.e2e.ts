import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

const idA = 'c5100000-0000-4000-8000-000000000001',
  idB = 'c5100000-0000-4000-8000-000000000002';
const now = '2026-12-28T15:00:00Z';
const previous = '2026-12-27T15:00:00Z';
const requestToday = 'c5100000-0000-4000-8000-000000000003';
const requestYesterday = 'c5100000-0000-4000-8000-000000000004';
const makeIdentity = (id: string, email: string) => ({
  user: {
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    identities: [],
  },
  jwt:
    [
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: id,
        role: 'authenticated',
        aud: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    ]
      .map((x) => Buffer.from(JSON.stringify(x)).toString('base64url'))
      .join('.') + '.fixture',
});
const a = makeIdentity(idA, 'a@example.invalid'),
  b = makeIdentity(idB, 'b@example.invalid');
test('owned order tracking survives a fresh device and does not expose a different customer', async ({
  browser,
  baseURL,
}, info) => {
  let status = 'SUBMITTED',
    reads = 0,
    guestReads = 0;
  let historyFailure: number | null = null;
  let profileFailure: number | null = null;
  let authFailure: number | null = null;
  let historyReads = 0;
  let holdHistory = false,
    historyStarted = false,
    releaseHistory = () => {};
  const historyGate = new Promise<void>((r) => {
    releaseHistory = r;
  });
  const respond = (route: Route, value: unknown, code = 200) =>
    route.fulfill({
      status: code,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
      },
    });
  const install = async (context: BrowserContext) => {
    await context.route('https://catalog.test/**', (route) => respond(route, catalog));
    await context.route('https://orders.test/**', (route) => {
      if (route.request().method() === 'OPTIONS') return respond(route, {});
      guestReads++;
      return respond(route, {}, 403);
    });
    await context.route('https://customer-auth.test/**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (request.method() === 'OPTIONS') return respond(route, {});
      if (url.pathname === '/auth/v1/token') {
        const identity = request.postDataJSON().email === a.user.email ? a : b;
        return respond(route, {
          access_token: identity.jwt,
          refresh_token: 'fixture-refresh-' + identity.user.id,
          token_type: 'bearer',
          expires_in: 3600,
          user: identity.user,
        });
      }
      const identity =
        request.headers().authorization === 'Bearer ' + a.jwt
          ? a
          : request.headers().authorization === 'Bearer ' + b.jwt
            ? b
            : null;
      if (!identity) return respond(route, {}, 401);
      if (url.pathname === '/auth/v1/user') {
        if (authFailure !== null) {
          const code = authFailure;
          authFailure = null;
          return respond(route, { message: 'fixture denied' }, code);
        }
        return respond(route, identity.user);
      }
      if (url.pathname === '/rest/v1/menu_customer_profiles' && profileFailure !== null) {
        const code = profileFailure;
        profileFailure = null;
        return respond(route, { message: 'fixture denied' }, code);
      }
      if (url.pathname === '/rest/v1/menu_customer_profiles')
        return respond(route, [
          {
            user_id: identity.user.id,
            name: identity === a ? 'Customer A' : 'Customer B',
            contact_number: '01012345678',
          },
        ]);
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1') {
        ++historyReads;
        if (historyFailure !== null) {
          const code = historyFailure;
          historyFailure = null;
          return respond(route, {}, code);
        }
        if (holdHistory) {
          historyStarted = true;
          await historyGate;
        }
        return respond(route, {
          schemaVersion: 1,
          orders:
            identity === a
              ? [
                  {
                    requestId: requestToday,
                    orderNumber: 'ON-1',
                    status,
                    createdAt: now,
                    updatedAt: now,
                    estimatedItemsSubtotalMinor: 18000,
                    items: [{ productName: 'Double Smash Burger', quantity: 1 }],
                  },
                  {
                    requestId: requestYesterday,
                    orderNumber: 'ON-1',
                    status: 'COLLECTED',
                    createdAt: previous,
                    updatedAt: previous,
                    estimatedItemsSubtotalMinor: 18000,
                    items: [{ productName: 'Yesterday Burger', quantity: 1 }],
                  },
                ]
              : [],
          nextCursor: null,
        });
      }
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_order_tracking_v1') {
        expect(request.postDataJSON()).toEqual({ p_order_number: 'ON-1' });
        return respond(route, null);
      }
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_order_tracking_v2') {
        const requestId = request.postDataJSON().p_request_id;
        expect([requestToday, requestYesterday]).toContain(requestId);
        reads++;
        const old = requestId === requestYesterday;
        return respond(
          route,
          identity === a
            ? {
                schemaVersion: 1,
                requestId,
                orderNumber: 'ON-1',
                status: old ? 'COLLECTED' : status,
                createdAt: old ? previous : now,
                updatedAt: old ? previous : now,
              }
            : null,
        );
      }
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v2') {
        expect(identity).toBe(a);
        const requestId = request.postDataJSON().p_request_id;
        expect([requestToday, requestYesterday]).toContain(requestId);
        const old = requestId === requestYesterday;
        return respond(route, {
          schemaVersion: 1,
          requestId,
          orderNumber: 'ON-1',
          status: old ? 'DONE' : 'ACTIVE',
          order: {
            displayOrderLabel: 'ON-1',
            operatorName: 'Worker',
            createdAt: old ? previous : now,
            fulfillment: { behavior: 'TAKE_AWAY', orderTypeLabel: 'Pickup', delivery: null },
            items: [
              {
                productName: old ? 'Yesterday Burger' : 'Double Smash Burger',
                unitPriceMinor: 18000,
                quantity: 1,
                modifiers: [],
                comboBeverages: [],
                itemNote: null,
              },
            ],
            orderNote: null,
            itemsSubtotalMinor: 18000,
            totalMinor: 18000,
            discountMinor: 0,
            deliveryFeeMinor: 0,
            payments: old
              ? [
                  {
                    method: { label: 'Cash' },
                    allocatedMinor: 18000,
                    receivedMinor: 18000,
                    changeMinor: 0,
                  },
                ]
              : [],
            onlinePaymentIntent: old
              ? null
              : { paymentAllocations: [{ method: 'CASH', amountMinor: 18000 }] },
          },
        });
      }
      if (url.pathname === '/auth/v1/logout') return respond(route, {});
      return respond(route, {}, 404);
    });
  };
  const login = async (context: BrowserContext, email: string) => {
    await install(context);
    const page = await context.newPage();
    await page.goto('/account');
    const account = page.getByRole('region', { name: 'Customer account' });
    await account.getByLabel('Email', { exact: true }).fill(email);
    await account.getByLabel('Password', { exact: true }).fill('fixture-password');
    await account.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(account.getByRole('heading', { name: 'My account' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('tux-tracked-orders-v1'))).toBeNull();
    return page;
  };
  if (!baseURL) throw new Error('The isolated Menu browser baseURL is required.');
  const first = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const other = await browser.newContext({ viewport: { width: 360, height: 800 }, baseURL });
  const outsider = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  try {
    const page1 = await login(first, a.user.email);
    await page1.getByRole('link', { name: 'View order history' }).click();
    await expect(page1.getByRole('heading', { name: 'Order history' })).toBeVisible();
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);
    await expect(page1.getByText('27 Dec 2026', { exact: false })).toBeVisible();
    await expect(page1.getByText('28 Dec 2026', { exact: false })).toBeVisible();
    const previousOrder = page1
      .locator('.tux-account-order')
      .filter({ hasText: 'Yesterday Burger' });
    const currentOrder = page1
      .locator('.tux-account-order')
      .filter({ hasText: 'Double Smash Burger' });
    await expect(currentOrder.getByRole('button', { name: 'View receipt' })).toHaveCount(0);
    await previousOrder.getByRole('button', { name: 'View receipt' }).click();
    const previousReceipt = page1.frameLocator('iframe[title="TUX thermal receipt"]');
    await expect(previousReceipt.getByText('Yesterday Burger', { exact: true })).toBeVisible();
    await expect(previousReceipt.getByText('Paid by', { exact: true })).toBeVisible();
    await expect(previousReceipt.getByText('Double Smash Burger', { exact: true })).toHaveCount(0);
    await page1.getByRole('button', { name: 'Close receipt' }).click();
    await page1.screenshot({ path: info.outputPath('history-duplicate-on-mobile.png') });
    holdHistory = true;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect.poll(() => historyStarted).toBe(true);
    try {
      await page1.screenshot({ path: info.outputPath('history-refresh-held.png') });
      await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);
      await expect(previousOrder.getByRole('button', { name: 'View receipt' })).toBeVisible();
      await expect(page1.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled();
    } finally {
      holdHistory = false;
      releaseHistory();
    }
    await expect(page1.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
    historyFailure = 503;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('alert')).toContainText('Showing the last confirmed orders.');
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);
    historyFailure = 403;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('alert')).toContainText('Order history is no longer available.');
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(0);
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);

    let previousHistoryReads = historyReads;
    profileFailure = 503;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('alert')).toContainText('Showing the last confirmed orders.');
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);
    expect(historyReads).toBe(previousHistoryReads);
    profileFailure = 403;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('alert')).toContainText('Order history is no longer available.');
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(0);
    expect(historyReads).toBe(previousHistoryReads);
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);
    previousHistoryReads = historyReads;
    authFailure = 403;
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(0);
    expect(historyReads).toBe(previousHistoryReads);
    await expect(page1.getByRole('alert')).toContainText('Order history is no longer available.');
    await page1.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page1.getByRole('heading', { name: 'ON-1', exact: true })).toHaveCount(2);

    await page1.locator('a[href="/track-order?request=' + requestToday + '"]').click();
    await expect(page1.locator('.status-label')).toHaveText('Submitted');
    await expect(page1.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
    // A second device starts from an empty browser, no local tracking token.
    const page2 = await login(other, a.user.email);
    await page2.getByRole('link', { name: 'View order history' }).click();
    await page2.locator('a[href="/track-order?request=' + requestToday + '"]').click();
    await expect(page2.locator('.status-label')).toHaveText('Submitted');
    status = 'PREPARING';
    await expect(page2.locator('.status-label')).toHaveText('Approved · Preparing', {
      timeout: 15000,
    });
    await expect(page1.locator('.status-label')).toHaveText('Approved · Preparing', {
      timeout: 15000,
    });
    await page2.getByRole('button', { name: 'View receipt', exact: true }).click();
    await expect(
      page2
        .frameLocator('iframe[title="TUX thermal receipt"]')
        .getByText('Requested payment (unpaid)', { exact: true }),
    ).toBeVisible();
    await page2.screenshot({ path: info.outputPath('mobile-owned-tracking-receipt.png') });
    await page2.getByRole('button', { name: 'Close receipt' }).click();
    status = 'READY_FOR_PICKUP';
    await page2.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page2.locator('.status-label')).toHaveText('Ready for pickup');
    await page2.screenshot({ path: info.outputPath('mobile-owned-ready.png') });
    const page3 = await login(outsider, b.user.email);
    await page3.goto('/track-order?request=' + requestToday);
    await expect(page3.getByRole('alert')).toHaveText(
      'This order is not available in your account.',
    );
    await expect(page3.locator('.tracking-number')).toHaveCount(0);
    await expect(page3.getByRole('button', { name: 'View receipt', exact: true })).toHaveCount(0);
    await page1.goto('/track-order?order=ON-1');
    await expect(page1.getByRole('alert')).toHaveText(
      'This order is not available in your account.',
    );
    await expect(page1.getByRole('button', { name: 'View receipt' })).toHaveCount(0);
    expect(reads).toBeGreaterThanOrEqual(5);
    expect(guestReads).toBe(0);
  } finally {
    await first.close();
    await other.close();
    await outsider.close();
  }
});
