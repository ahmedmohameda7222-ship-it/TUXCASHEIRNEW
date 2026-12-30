import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';
const now = '2026-12-28T15:00:00Z';
function userFixture(id: string, name: string) {
  const user = {
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email: name.toLowerCase() + '@example.invalid',
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    identities: [],
  };
  const access_token =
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
      .join('.') + '.fixture';
  return {
    access_token,
    refresh_token: 'fixture-refresh-' + name,
    token_type: 'bearer',
    expires_in: 3600,
    user,
  };
}
test('account A order response cannot be shown under account B after a cross-tab identity switch', async ({
  context,
  page,
}) => {
  await exerciseCheckoutSubjectSwitch(context, page, false);
});

test('definitely rejected account A checkout cannot rebind its private note to account B or its newer cart', async ({
  context,
  page,
}) => {
  await exerciseCheckoutSubjectSwitch(context, page, true);
});

test('an open product editor cannot commit after a cross-tab account switch', async ({
  context,
  page,
}) => {
  await exerciseCheckoutSubjectSwitch(context, page, false, true);
});

test('late confirmed profile save cannot expose account A after account B signs in', async ({
  context,
  page,
}) => {
  await exerciseCheckoutSubjectSwitch(context, page, false, false, true);
});

async function exerciseCheckoutSubjectSwitch(
  context: BrowserContext,
  page: Page,
  definitelyRejected: boolean,
  editing = false,
  editingProfile = false,
) {
  const a = userFixture('ca000000-0000-4000-8000-000000000001', 'Alpha'),
    b = userFixture('ca000000-0000-4000-8000-000000000002', 'Beta');
  let startB = () => {},
    releaseB = () => {},
    startOrder = () => {},
    releaseOrder = () => {};
  const bStarted = new Promise<void>((r) => {
      startB = r;
    }),
    bHeld = new Promise<void>((r) => {
      releaseB = r;
    }),
    orderStarted = new Promise<void>((r) => {
      startOrder = r;
    }),
    orderHeld = new Promise<void>((r) => {
      releaseOrder = r;
    });
  let startProfile = () => {},
    releaseProfile = () => {};
  const profileStarted = new Promise<void>((r) => {
    startProfile = r;
  });
  const profileHeld = new Promise<void>((r) => {
    releaseProfile = r;
  });
  let profileWrites = 0;
  let heldLogout: { started: () => void; released: Promise<void> } | null = null;
  function holdNextLogout() {
    let start = () => {},
      release = () => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    heldLogout = { started: start, released };
    return { started, release };
  }
  let sent = 0;
  let trackedStatus = 'SUBMITTED',
    receiptReads = 0;
  let startReceipt = () => {},
    releaseReceipt = () => {};
  const receiptStarted = new Promise<void>((r) => {
    startReceipt = r;
  });
  const receiptHeld = new Promise<void>((r) => {
    releaseReceipt = r;
  });
  const respond = (route: Route, value: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,OPTIONS',
      },
    });
  await context.route('https://catalog.test/**', (r) => respond(r, catalog));
  await context.route('https://customer-auth.test/**', async (route) => {
    const request = route.request(),
      u = new URL(request.url());
    if (request.method() === 'OPTIONS') return respond(route, {});
    if (u.pathname === '/auth/v1/token') {
      if (request.postDataJSON().email === b.user.email) {
        startB();
        await bHeld;
        return respond(route, b);
      }
      return respond(route, a);
    }
    const identity =
      request.headers().authorization === 'Bearer ' + a.access_token
        ? a
        : request.headers().authorization === 'Bearer ' + b.access_token
          ? b
          : null;
    if (!identity) return respond(route, {}, 401);
    if (u.pathname === '/auth/v1/user') return respond(route, identity.user);
    if (u.pathname === '/auth/v1/logout') {
      const hold = heldLogout;
      heldLogout = null;
      if (hold) {
        hold.started();
        await hold.released;
      }
      return respond(route, {});
    }
    if (u.pathname === '/rest/v1/menu_customer_profiles' && request.method() === 'PATCH') {
      expect(identity).toBe(a);
      expect(u.searchParams.get('user_id')).toBe('eq.' + a.user.id);
      expect(request.postDataJSON()).toEqual({
        name: 'Alpha private changed name',
        contact_number: '01012345678',
      });
      profileWrites++;
      startProfile();
      await profileHeld;
      return respond(route, [
        { user_id: a.user.id, name: 'Alpha private changed name', contact_number: '01012345678' },
      ]);
    }
    if (u.pathname === '/rest/v1/menu_customer_profiles')
      return respond(route, [
        {
          user_id: identity.user.id,
          name: identity === a ? 'Alpha' : 'Beta',
          contact_number: '01012345678',
        },
      ]);
    if (u.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
    if (u.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    if (u.pathname === '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v2') {
      expect(request.postDataJSON()).toEqual({
        p_request_id: 'ca000000-0000-4000-8000-000000000003',
      });
      expect(identity).toBe(a);
      receiptReads++;
      startReceipt();
      await receiptHeld;
      try {
        await respond(route, {
          schemaVersion: 1,
          requestId: 'ca000000-0000-4000-8000-000000000003',
          orderNumber: 'ON-87',
          status: 'ACTIVE',
          order: {
            displayOrderLabel: 'ON-87',
            operatorName: 'Worker',
            createdAt: now,
            fulfillment: { behavior: 'TAKE_AWAY', orderTypeLabel: 'Pickup', delivery: null },
            onlineCustomer: { name: 'Alpha', normalizedPhone: '01012345678' },
            items: [
              {
                productName: 'Double Smash Burger',
                quantity: 1,
                unitPriceMinor: 18000,
                modifiers: [],
                comboBeverages: [],
              },
            ],
            orderNote: null,
            itemsSubtotalMinor: 18000,
            totalMinor: 18000,
            discountMinor: 0,
            deliveryFeeMinor: 0,
            onlinePaymentIntent: { paymentAllocations: [{ method: 'CASH', amountMinor: 18000 }] },
            payments: [],
          },
        });
      } catch {
        /* Browser aborts the obsolete receipt request on identity change. */
      }
      return;
    }
    return respond(route, {}, 404);
  });
  await context.route('https://orders.test/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return respond(route, {});
    if (route.request().postDataJSON().action === 'TRACK_ORDER') {
      expect(route.request().postDataJSON().trackingToken).toBe('c'.repeat(64));
      return respond(route, {
        schemaVersion: 1,
        orderNumber: 'ON-87',
        status: trackedStatus,
        updatedAt: now,
      });
    }
    expect(route.request().headers().authorization).toBe('Bearer ' + a.access_token);
    sent++;
    startOrder();
    await orderHeld;
    if (definitelyRejected)
      return respond(
        route,
        { schemaVersion: 1, error: { code: 'fulfillment_outside_hours' } },
        409,
      );
    return respond(
      route,
      {
        schemaVersion: 1,
        requestId: 'ca000000-0000-4000-8000-000000000003',
        status: 'PENDING',
        orderNumber: 'ON-87',
        trackingToken: 'c'.repeat(64),
      },
      202,
    );
  });
  const other = await context.newPage();
  await Promise.all([page.goto('/account'), other.goto('/account')]);
  const panel = page.getByRole('region', { name: 'Customer account' }),
    otherPanel = other.getByRole('region', { name: 'Customer account' });
  await otherPanel.getByLabel('Email', { exact: true }).fill(b.user.email);
  await otherPanel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await otherPanel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await bStarted;
  await panel.getByLabel('Email', { exact: true }).fill(a.user.email);
  await panel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(panel.getByText('Alpha', { exact: true })).toBeVisible();
  if (editingProfile) {
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await panel.getByLabel('Your name').fill('Alpha private changed name');
    await panel.getByRole('button', { name: 'Save profile' }).click();
    await profileStarted;
    try {
      releaseB();
      await expect(otherPanel.getByText('Beta', { exact: true })).toBeVisible();
      await expect(panel.getByText('Beta', { exact: true })).toBeVisible();
      await expect(panel.getByText('Alpha private changed name', { exact: true })).toHaveCount(0);
    } finally {
      releaseProfile();
    }
    await page.waitForTimeout(500);
    await expect(panel.getByText('Beta', { exact: true })).toBeVisible();
    await expect(panel.getByText('Alpha private changed name', { exact: true })).toHaveCount(0);
    expect(profileWrites).toBe(1);
    expect(sent).toBe(0);
    return;
  }
  await page.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
  await page.getByRole('button', { name: 'Add · EGP 180' }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  if (editing) {
    const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
    const original = await page.evaluate(() => localStorage.getItem('tux-cart'));
    await bag.getByRole('button', { name: 'Edit product', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit TUXIFY Double' });
    await editor.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
    releaseB();
    await expect(otherPanel.getByText('Beta', { exact: true })).toBeVisible();
    await expect(editor).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toEqual(original);
    expect(sent).toBe(0);
    return;
  }
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Checkout' });
  await expect(dialog.getByText('Ordering with your account', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Use my account/ })).toHaveCount(0);
  await expect(dialog.getByLabel('Your name')).toHaveValue('Alpha');
  await dialog.getByLabel('Order note (optional)').fill('Private note for Alpha');
  await dialog.getByRole('button', { name: 'Cash', exact: true }).click();
  await dialog.getByRole('button', { name: /^Place order ·/ }).click();
  await orderStarted;
  releaseB();
  await expect(otherPanel.getByText('Beta', { exact: true })).toBeVisible();
  // The first tab's live Auth SDK receives the B sign-in event while A's POST is pending.
  await expect(dialog.getByLabel('Your name')).toHaveValue('Beta');
  await expect(dialog.getByLabel('Order note (optional)')).toHaveValue('');
  // The bag is browser-shared and must preserve A's existing item. B adds
  // two more items while A's POST holds the checkout lock. A stale tab must
  // not replace the first item, and A's response must not erase the new bag.
  await other.getByRole('link', { name: 'Menu', exact: true }).click();
  const beforeBAdd = await other.evaluate(() => localStorage.getItem('tux-cart'));
  expect(JSON.parse(beforeBAdd ?? '[]')[0].quantity).toBe(1);
  for (let i = 0; i < 2; i++) {
    await other.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]').click();
    await other.getByRole('button', { name: 'Add · EGP 180' }).click();
    await expect(other.getByRole('dialog')).toHaveCount(0);
  }
  const bCart = await other.evaluate(() => localStorage.getItem('tux-cart'));
  expect(JSON.parse(bCart ?? '[]')[0].quantity).toBe(3);
  const response = page.waitForResponse(
    (r) => r.url().includes('orders.test') && r.request().method() === 'POST',
  );
  releaseOrder();
  await response;
  if (definitelyRejected) {
    await expect(dialog.getByText('Pickup is closed right now.', { exact: false })).toBeVisible();
    await expect(dialog.getByLabel('Order note (optional)')).toHaveValue('');
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
      )
      .toBeNull();
    expect(await other.evaluate(() => localStorage.getItem('tux-cart'))).toEqual(bCart);
    expect(
      await page.evaluate(() => sessionStorage.getItem('tux:menu:order-note-draft:v1') ?? ''),
    ).not.toContain('Private note for Alpha');
    await expect(page.getByRole('heading', { name: 'Order received' })).toHaveCount(0);
    expect(sent).toBe(1);
    return;
  }
  await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
  expect(sent).toBe(1);
  await expect(page.getByText('ON-87', { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: `Contact ${catalog.shop.displayName} on WhatsApp` }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Track your order' })).toHaveCount(0);
  await expect(page.getByText('Previous checkout completed')).toBeVisible();
  expect(await other.evaluate(() => localStorage.getItem('tux-cart'))).toEqual(bCart);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
    )
    .toBeNull();
  expect(
    await page.evaluate(() => localStorage.getItem('tux-tracked-orders-v1') ?? ''),
  ).not.toContain('c'.repeat(64));
  await page.getByRole('button', { name: 'Close cart' }).click();
  await page.getByRole('link', { name: 'Track order' }).click();
  await expect(page.getByText('No orders tracked on this device')).toBeVisible();
  await page.getByRole('link', { name: 'My account' }).click();
  await expect(panel.getByText('Beta', { exact: true })).toBeVisible();
  const firstLogout = holdNextLogout();
  await panel.getByRole('button', { name: 'Sign out' }).click();
  await firstLogout.started;
  // The actual SDK removes local auth and broadcasts before server revocation.
  // Never expose a fillable sign-in form while the submitting tab still signs out.
  try {
    await expect(panel.getByText('Beta', { exact: true })).toHaveCount(0);
    await expect(panel.getByText('Signing out…', { exact: true })).toBeVisible();
    await expect(panel.getByLabel('Email', { exact: true })).toHaveCount(0);
  } finally {
    firstLogout.release();
  }
  await panel.getByLabel('Email', { exact: true }).fill(a.user.email);
  await panel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(panel.getByText('Alpha', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Track order' }).click();
  await expect(page.locator('.tracking-number')).toHaveText('ON-87');
  await expect(page.locator('.status-label')).toHaveText('Submitted');
  expect(sent).toBe(1);
  trackedStatus = 'PREPARING';
  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(page.locator('.status-label')).toHaveText('Approved · Preparing');
  await page.getByRole('button', { name: 'View receipt', exact: true }).click();
  await receiptStarted;
  await expect(page.getByRole('dialog', { name: 'Order receipt' })).toBeVisible();
  // While A's receipt is held, another tab signs out and logs into B.
  await other.getByRole('link', { name: 'My account' }).click();
  await expect(otherPanel.getByText('Alpha', { exact: true })).toBeVisible();
  await otherPanel.getByRole('button', { name: 'Sign out' }).click();
  await otherPanel.getByLabel('Email', { exact: true }).fill(b.user.email);
  await otherPanel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await otherPanel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(otherPanel.getByText('Beta', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Order receipt' })).toHaveCount(0);
  releaseReceipt();
  await expect(page.getByText('No orders tracked on this device')).toBeVisible();
  await expect(page.locator('iframe[title="TUX thermal receipt"]')).toHaveCount(0);
  expect(receiptReads).toBe(1);
  expect(sent).toBe(1);
  // A new sign-in on the other tab may happen while the older logout response
  // is outstanding. That response must not erase the new session or contact data.
  await page.getByRole('link', { name: 'My account' }).click();
  await expect(panel.getByText('Beta', { exact: true })).toBeVisible();
  const secondLogout = holdNextLogout();
  await panel.getByRole('button', { name: 'Sign out' }).click();
  await secondLogout.started;
  try {
    await otherPanel.getByLabel('Email', { exact: true }).fill(a.user.email);
    await otherPanel.getByLabel('Password', { exact: true }).fill('fixture-password');
    await otherPanel.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(otherPanel.getByText('Alpha', { exact: true })).toBeVisible();
    await expect(panel.getByText('Beta', { exact: true })).toHaveCount(0);
  } finally {
    secondLogout.release();
  }
  await expect(panel.getByText('Alpha', { exact: true })).toBeVisible();
  await expect(panel.getByText('Beta', { exact: true })).toHaveCount(0);
}
