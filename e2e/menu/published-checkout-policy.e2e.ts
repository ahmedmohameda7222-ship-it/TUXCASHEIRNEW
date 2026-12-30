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

async function openCart(
  page: Page,
  ordering: OrderingFixture,
  shop: Record<string, unknown> = {},
): Promise<void> {
  await page.route(`${CATALOG_URL}**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...catalogFixture(ordering),
        shop: { ...catalogFixture(ordering).shop, ...shop },
      }),
    });
  });
  await page.goto('/order-now', { waitUntil: 'networkidle' });
  await page
    .getByRole('button', { name: /^Canonical Tux Burger,/ })
    .first()
    .click();
  await page
    .getByRole('dialog', { name: 'Canonical Tux Burger' })
    .getByRole('button', { name: /^Add ·/ })
    .click();
  await bagTrigger(page).click();
  await expect(page.getByRole('dialog', { name: 'Your bag', exact: true })).toBeVisible();
}

function bagTrigger(page: Page) {
  return (page.viewportSize()?.width ?? 1440) <= 620
    ? page.getByRole('button', { name: 'View bag', exact: true })
    : page.getByRole('button', { name: 'Cart', exact: true });
}
async function openCheckout(page: Page) {
  const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout', exact: true });
  await expect(checkout).toBeVisible();
  return checkout;
}
const placeOrder = (page: Page) => page.getByRole('button', { name: /^Place order ·/i });
const readSavedCart = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tux-cart') ?? '[]'));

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

  await openCheckout(page);
  await expect(page.getByRole('button', { name: /Pickup/i })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Delivery.*Currently unavailable/i }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cash' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'InstaPay' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Split payment' })).toHaveCount(0);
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

  await expect(page.getByRole('alert')).toContainText('Online orders are currently paused.');
  await expect(
    page.getByRole('dialog', { name: 'Your bag' }).getByRole('button', { name: /^Checkout ·/ }),
  ).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Checkout', exact: true })).toHaveCount(0);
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

  await expect(page.getByRole('alert')).toContainText('Minimum order is EGP 200.');
  await expect(
    page.getByRole('dialog', { name: 'Your bag' }).getByRole('button', { name: /^Checkout ·/ }),
  ).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Checkout', exact: true })).toHaveCount(0);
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
  // Delivery-only authority blocks entry to checkout itself; no fulfillment option can be submitted.
  await expect(page.getByText('Delivery currently unavailable', { exact: true })).toBeVisible();
  await expect(
    page
      .locator('.pickup-status')
      .getByText('Online ordering is currently unavailable.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Online ordering is currently unavailable.');
  await expect(
    page.getByRole('dialog', { name: 'Your bag' }).getByRole('button', { name: /^Checkout ·/ }),
  ).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Checkout', exact: true })).toHaveCount(0);
  expect(requests).toBe(0);
});

for (const width of [390, 1440]) {
  test(`pickup-only checkout clearly exposes unavailable delivery at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await openCart(page, openOrdering);
    await openCheckout(page);
    await page.getByLabel('Your name').fill('Demo customer');
    await expect(page.getByText('Added to your bag', { exact: true })).toBeHidden();
    const pickup = page.getByRole('button', { name: /Pickup/i });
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
  const cart = page.getByRole('dialog', { name: 'Your bag' });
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
  await expect(bagTrigger(page)).toBeFocused();
});

test('pending checkout freezes intent and a lost response retries the same request without clearing cart', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  const originalCart = await readSavedCart(page);
  const cart = await openCheckout(page);
  const submitted: unknown[] = [];
  let releaseFirst!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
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
  await page.getByLabel('Your name').fill('Demo customer');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await placeOrder(page).click();
  try {
    await expect.poll(() => submitted.length).toBe(1);
    await expect(page.getByRole('button', { name: /Placing order/i })).toBeDisabled();
    // Quantity and removal controls are not rendered in checkout. Navigation back to
    // the bag is frozen during submission, so the existing intent cannot be mutated.
    await expect(cart.getByRole('button', { name: /Increase quantity/ })).toHaveCount(0);
    await expect(cart.getByRole('button', { name: /Decrease quantity/ })).toHaveCount(0);
    await expect(cart.getByRole('button', { name: /Remove/ })).toHaveCount(0);
    await expect(cart.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
    expect(await readSavedCart(page)).toEqual(originalCart);
    await expect(page.getByLabel('Your name')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'InstaPay', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Close cart' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(cart).toBeVisible();
  } finally {
    releaseFirst();
  }
  await expect(page.getByRole('alert')).toContainText('We could not place your order');
  expect(await readSavedCart(page)).toEqual(originalCart);
  await expect(cart.getByRole('button', { name: 'Back', exact: true })).toBeEnabled();
  await cart.getByRole('button', { name: 'Back', exact: true }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByRole('button', { name: /Increase quantity/ })).toBeEnabled();
  await expect(bag.getByRole('button', { name: /Decrease quantity/ })).toBeEnabled();
  await expect(bag.getByRole('button', { name: /Remove/ })).toBeEnabled();
  await openCheckout(page);
  await expect(page.getByLabel('Your name')).toHaveValue('Demo customer');
  await placeOrder(page).click();
  await expect(page.getByRole('heading', { name: 'Order received', exact: true })).toBeVisible();
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toEqual(submitted[0]);
  expect(await readSavedCart(page)).toEqual([]);
});

test('checkout timeout leaves original cart and reuses exact key even after delayed response', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  const originalCart = await readSavedCart(page);
  await openCheckout(page);
  await page.clock.install();
  const requests: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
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
  await page.getByLabel('Your name').fill('Demo customer');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await placeOrder(page).click();
  try {
    await expect.poll(() => requests.length).toBe(1);
    await page.clock.fastForward(15_001);
    await expect(page.getByRole('alert')).toContainText('Your bag is saved');
    expect(await readSavedCart(page)).toEqual(originalCart);
    await expect(page.getByLabel('Your name')).toHaveValue('Demo customer');
    await page.getByLabel('Your name').fill('Changed customer');
    await placeOrder(page).click();
    await expect(page.getByRole('alert')).toContainText(
      'previous request may already have reached TUX',
    );
    expect(requests).toHaveLength(1);
    await page.getByLabel('Your name').fill('Demo customer');
    await placeOrder(page).click();
    await expect(page.getByRole('heading', { name: 'Order received', exact: true })).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(await readSavedCart(page)).toEqual([]);
  } finally {
    release();
  }
});

test('recognized authoritative rejection allows correction and fresh intent while preserving the cart', async ({
  page,
}) => {
  await openCart(page, openOrdering);
  const originalCart = await readSavedCart(page);
  await openCheckout(page);
  const requests: { idempotencyKey: string; customer: { name: string } }[] = [];
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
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
  await page.getByLabel('Your name').fill('Demo customer');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await placeOrder(page).click();
  await expect(page.getByRole('alert')).toContainText('TUX could not accept this order');
  expect(await readSavedCart(page)).toEqual(originalCart);
  await page.getByLabel('Your name').fill('Corrected customer');
  await placeOrder(page).click();
  await expect(page.getByRole('heading', { name: 'Order received', exact: true })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.customer.name).toBe('Corrected customer');
  expect(requests[1]!.idempotencyKey).not.toBe(requests[0]!.idempotencyKey);
  expect(await readSavedCart(page)).toEqual([]);
});

for (const width of [390, 1440]) {
  test(`explains opening hours in Menu and bag at ${width}px without authorizing checkout`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.clock.setFixedTime(new Date('2026-12-30T11:13:00Z'));
    let submissions = 0;
    await page.route(`${ORDER_INTAKE_URL}**`, (route) => {
      submissions++;
      return route.abort();
    });
    await openCart(
      page,
      { ...openOrdering, available: false, fulfillmentPreferences: [] },
      {
        timezone: 'Africa/Cairo',
        weeklyHours: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          serviceKind: 'OPEN',
          dayOfWeek,
          opensLocal: '15:00:00',
          closesLocal: '03:00:00',
          active: dayOfWeek !== 6,
        })),
        specialHours: [],
      },
    );
    const message = "We're currently closed. We open at 3:00 PM.";
    const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
    await expect(bag.getByRole('alert')).toHaveText(message);
    await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
    await expect(
      bag.getByText('You can review or edit your bag while ordering is unavailable.'),
    ).toBeVisible();
    await bag.screenshot({ path: testInfo.outputPath('closed-bag.png') });
    await bag.getByRole('button', { name: 'Close cart' }).click();
    await expect(page.locator('.pickup-status')).toContainText(message);
    await expect(page.locator('footer')).toContainText(message);
    await page
      .locator('.pickup')
      .screenshot({ path: testInfo.outputPath('closed-menu-banner.png') });
    expect(submissions).toBe(0);
  });
}

for (const width of [390, 1440]) {
  test(`bag blocks a product that becomes unpriced while a paid product remains (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const initialTime = new Date('2026-12-30T13:30:00Z');
    await page.clock.setFixedTime(initialTime);
    const fixture = catalogFixture(openOrdering);
    const burger = fixture.products[0]!;
    fixture.products.push({
      ...burger,
      id: '30000000-0000-4000-8000-000000000002',
      name: 'Second paid burger',
      slug: 'second-paid-burger',
      sortOrder: 1,
    });
    let submissions = 0;
    await page.route(`${ORDER_INTAKE_URL}**`, (route) => {
      submissions++;
      return route.abort();
    });
    await page.route(`${CATALOG_URL}**`, (route) => route.fulfill({ json: fixture }));
    await page.goto('/menu', { waitUntil: 'networkidle' });
    for (const name of ['Canonical Tux Burger', 'Second paid burger']) {
      await page
        .getByRole('button', { name: new RegExp(`^${name},`) })
        .first()
        .click();
      await page
        .getByRole('dialog', { name })
        .getByRole('button', { name: /^Add ·/ })
        .click();
    }
    await bagTrigger(page).click();
    const bag = page.getByRole('dialog', { name: 'Your bag', exact: true });
    const checkout = bag.getByRole('button', { name: /^Checkout ·/ });
    await expect(checkout).toBeEnabled();
    const saved = await readSavedCart(page);
    expect(saved).toHaveLength(2);
    burger.priceMinor = 0;
    await page.clock.setFixedTime(new Date(initialTime.valueOf() + 2000));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(bag.getByRole('alert')).toHaveText(
      'A product or extra in your bag is no longer available. Edit this product or remove it before checkout.',
    );
    await expect(checkout).toBeDisabled();
    expect(await readSavedCart(page)).toEqual(saved);
    await expect(
      bag.locator('.v14-cart-line').filter({ hasText: 'Canonical Tux Burger' }),
    ).toContainText('Price unavailable');
    await bag.getByRole('button', { name: 'Close cart' }).click();
    if (width <= 620) {
      await expect(page.getByRole('button', { name: 'View bag' })).toContainText(
        'Price unavailable',
      );
    } else {
      const desktopBag = page.locator('aside.desktop-bag');
      await expect(desktopBag.getByRole('button', { name: 'Review bag' })).toBeVisible();
      await expect(desktopBag.locator('.total-row')).toContainText('Unavailable');
    }
    await bagTrigger(page).click();
    await expect(checkout).toBeDisabled();
    await bag
      .locator('.v14-cart-line')
      .filter({ hasText: 'Canonical Tux Burger' })
      .getByRole('button', { name: 'Remove Canonical Tux Burger', exact: true })
      .click();
    await expect(checkout).toBeEnabled();
    await expect(bag.getByRole('alert')).toHaveCount(0);
    expect((await readSavedCart(page)).length).toBe(1);
    expect(submissions).toBe(0);
  });
}

for (const code of [
  'payment_method_unavailable',
  'minimum_order_not_met',
  'fulfillment_unavailable',
  'invalid_selection',
] as const) {
  test(`authoritative ${code} immediately fences stale pickup settings without another POST`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCart(page, openOrdering);
    const original = await readSavedCart(page);
    const checkout = await openCheckout(page);
    let reads = 0,
      posts = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${CATALOG_URL}**`, async (route) => {
      reads++;
      await held;
      const ordering: OrderingFixture = {
        ...openOrdering,
        ...(code === 'payment_method_unavailable' ? { paymentPreferences: ['INSTAPAY'] } : {}),
        ...(code === 'minimum_order_not_met' ? { minimumOrderMinor: 100000 } : {}),
        ...(code === 'fulfillment_unavailable' ? { fulfillmentPreferences: ['DELIVERY'] } : {}),
      };
      const catalog = catalogFixture(ordering);
      if (code === 'invalid_selection') catalog.products[0]!.soldOut = true;
      await route.fulfill({ json: { ...catalog, revision: 'c'.repeat(64) } });
    });
    await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
      posts++;
      return route.fulfill({ status: 409, json: { schemaVersion: 1, error: { code } } });
    });
    try {
      await checkout.getByLabel('Your name').fill('Fixture customer');
      await checkout.getByLabel('Contact number').fill('01012345678');
      await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
      await placeOrder(page).click();
      await expect.poll(() => posts).toBe(1);
      await expect.poll(() => reads, { timeout: 1500 }).toBe(1);
      await expect(placeOrder(page)).toBeDisabled();
      expect(await readSavedCart(page)).toEqual(original);
      release();
      if (code === 'payment_method_unavailable') {
        await expect(checkout.getByRole('button', { name: 'Cash', exact: true })).toHaveCount(0);
        await expect(checkout.getByRole('button', { name: 'InstaPay', exact: true })).toBeVisible();
      }
      await expect(placeOrder(page)).toBeDisabled();
      expect(posts).toBe(1);
    } finally {
      release();
    }
  });
}

test('ambiguous pickup response followed by configuration rejection retains exact journal and accepts only exact replay', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCart(page, openOrdering);
  const original = await readSavedCart(page);
  const checkout = await openCheckout(page);
  const requests: unknown[] = [];
  await page.route(`${ORDER_INTAKE_URL}**`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort('failed');
    if (requests.length === 2)
      return route.fulfill({
        status: 409,
        json: { schemaVersion: 1, error: { code: 'checkout_configuration_changed' } },
      });
    return route.fulfill({
      status: 200,
      json: {
        schemaVersion: 1,
        requestId: '70000000-0000-4000-8000-000000000001',
        status: 'PENDING',
      },
    });
  });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await placeOrder(page).click();
  const retry = page.getByRole('button', { name: 'Retry previous order' });
  await expect(retry).toBeEnabled();
  const journal = await page.evaluate(() =>
    localStorage.getItem('tux:menu:pending-online-order-attempt:v1'),
  );
  expect(journal).not.toBeNull();
  await retry.click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(page.getByRole('region', { name: 'Previous checkout recovery' })).toContainText(
    'may already have reached TUX',
  );
  expect(
    await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
  ).toBe(journal);
  expect(await readSavedCart(page)).toEqual(original);
  await retry.click();
  await expect(page.getByRole('heading', { name: 'Order received', exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]).toEqual(requests[0]);
  expect(await readSavedCart(page)).toEqual([]);
});
