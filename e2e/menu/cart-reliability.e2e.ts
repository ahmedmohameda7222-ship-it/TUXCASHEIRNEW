import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const comboId = '67318a26-759b-5f8e-be0a-2ab3e75b0714';
const pattyModifier = '38a45d7f-d542-3b88-1467-6a323df5bad8';

async function catalogFixture(page: Page, response: () => unknown) {
  await page.route(`${catalogUrl}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(response()),
    }),
  );
}
async function addProduct(page: Page, id = productId) {
  await page.locator(`[data-product="${id}"]`).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Add ·/ })
    .click();
}
async function openBag(page: Page) {
  await page.getByRole('button', { name: 'Cart', exact: true }).click();
  return page.getByRole('dialog', { name: 'Your bag', exact: true });
}
async function openPickupCheckout(page: Page) {
  await addProduct(page);
  const bag = await openBag(page);
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout', exact: true });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  return checkout;
}

test('storage-denied browser keeps menu browsable and explicitly blocks checkout', async ({
  page,
}, info) => {
  await catalogFixture(page, () => catalog);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Denied', 'SecurityError');
      },
    });
  });
  await page.goto('/menu');
  await expect(page.getByRole('heading', { name: 'Our menu' })).toBeVisible({ timeout: 3000 });
  await addProduct(page);
  const bag = await openBag(page);
  await expect(bag.getByRole('alert')).toContainText('Your bag cannot be saved in this browser.');
  await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  await bag.screenshot({ path: info.outputPath('storage-denied-safe-bag.png') });
});

test('invalid saved cart is preserved, recoverable explicitly and cannot crash Menu', async ({
  page,
}, info) => {
  await catalogFixture(page, () => catalog);
  await page.addInitScript(() => localStorage.setItem('tux-cart', '{"unsupported":"legacy-cart"}'));
  await page.goto('/menu');
  await expect(page.getByRole('heading', { name: 'Our menu' })).toBeVisible({ timeout: 3000 });
  const bag = await openBag(page);
  await expect(bag.getByRole('alert')).toContainText(
    'Your saved bag could not be restored safely.',
  );
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBe(
    '{"unsupported":"legacy-cart"}',
  );
  await bag.screenshot({ path: info.outputPath('invalid-cart-recovery.png') });
  await bag.getByRole('button', { name: 'Clear saved bag' }).click();
  await expect(bag.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBe('[]');
});

test('quota/write-denied bag remains browsable and does not send order', async ({ page }) => {
  await catalogFixture(page, () => catalog);
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'tux-cart') throw new DOMException('Quota denied', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  let sends = 0;
  await page.route(`${ordersUrl}**`, (route) => {
    sends++;
    return route.abort();
  });
  await page.goto('/menu');
  await expect(page.getByRole('heading', { name: 'Our menu' })).toBeVisible({ timeout: 3000 });
  await addProduct(page);
  const bag = await openBag(page);
  await expect(bag.getByRole('alert')).toContainText('Your bag cannot be saved in this browser.');
  await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeDisabled();
  expect(sends).toBe(0);
});

test('authoritative pickup closure immediately invalidates policy and preserves current bag', async ({
  page,
}, info) => {
  let closed = false;
  let catalogReads = 0;
  let sends = 0;
  await catalogFixture(page, () => {
    catalogReads++;
    return closed
      ? {
          ...catalog,
          ordering: {
            ...catalog.ordering,
            available: false,
            temporaryClosed: true,
            fulfillmentPreferences: [],
          },
        }
      : catalog;
  });
  await page.route(`${ordersUrl}**`, (route) => {
    sends++;
    closed = true;
    return route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, error: { code: 'fulfillment_outside_hours' } }),
    });
  });
  await page.goto('/menu');
  const checkout = await openPickupCheckout(page);
  await checkout.getByLabel('Order note (optional)').fill('Keep this note');
  const before = catalogReads;
  const place = checkout.getByRole('button', { name: /^Place order ·/ });
  await place.click();
  await expect(checkout.getByRole('alert')).toContainText('Pickup is closed right now.', {
    timeout: 3000,
  });
  await expect(place).toBeDisabled();
  await expect.poll(() => catalogReads, { timeout: 3000 }).toBeGreaterThan(before);
  await expect(checkout.getByLabel('Order note (optional)')).toHaveValue('Keep this note');
  expect(
    JSON.parse((await page.evaluate(() => localStorage.getItem('tux-cart'))) ?? '[]'),
  ).toHaveLength(1);
  expect(sends).toBe(1);
  await checkout.screenshot({ path: info.outputPath('pickup-closed-recovered.png') });
  // Once the restaurant reopens, the same tab should still recover the draft.
  closed = false;
  await page.reload();
  const bag = await openBag(page);
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  await expect(
    page.getByRole('dialog', { name: 'Checkout' }).getByLabel('Order note (optional)'),
  ).toHaveValue('Keep this note');
});

test('a definite rejection cannot attach an earlier guest note to a cart changed by another tab', async ({
  context,
  page,
}) => {
  await catalogFixture(page, () => catalog);
  let release = () => {};
  let posted = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    posted = r;
  });
  await page.route(`${ordersUrl}**`, async (route) => {
    posted();
    await held;
    return route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, error: { code: 'fulfillment_outside_hours' } }),
    });
  });
  await page.goto('/menu');
  const checkout = await openPickupCheckout(page);
  await checkout.getByLabel('Order note (optional)').fill('Private note for original cart');
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  await started;
  const other = await context.newPage();
  await catalogFixture(other, () => catalog);
  await other.goto('/menu');
  await addProduct(other);
  await expect
    .poll(() =>
      other.evaluate(() => JSON.parse(localStorage.getItem('tux-cart') ?? '[]')[0]?.quantity),
    )
    .toBe(2);
  const updated = await other.evaluate(() => localStorage.getItem('tux-cart'));
  expect(JSON.parse(updated ?? '[]')[0].quantity).toBe(2);
  release();
  await expect(checkout.getByText('Pickup is closed right now.', { exact: false })).toBeVisible();
  await expect(checkout.getByLabel('Order note (optional)')).toHaveValue('');
  expect(await other.evaluate(() => localStorage.getItem('tux-cart'))).toBe(updated);
  expect(
    await page.evaluate(() => sessionStorage.getItem('tux:menu:order-note-draft:v1') ?? ''),
  ).not.toContain('Private note for original cart');
  await other.close();
});

test('a closure following a lost acknowledgement preserves the exact pending attempt and note', async ({
  page,
}) => {
  let closed = false;
  await catalogFixture(page, () =>
    closed
      ? {
          ...catalog,
          ordering: {
            ...catalog.ordering,
            available: false,
            temporaryClosed: true,
            fulfillmentPreferences: [],
          },
        }
      : catalog,
  );
  const sent: unknown[] = [];
  await page.route(`${ordersUrl}**`, (route) => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) return route.abort();
    closed = true;
    return route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, error: { code: 'fulfillment_outside_hours' } }),
    });
  });
  await page.goto('/menu');
  const checkout = await openPickupCheckout(page);
  await checkout.getByLabel('Order note (optional)').fill('Do not lose this original note');
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  const retry = checkout.getByRole('button', { name: 'Retry previous order' });
  await expect(retry).toBeVisible();
  const prior = await page.evaluate(() =>
    localStorage.getItem('tux:menu:pending-online-order-attempt:v1'),
  );
  expect(prior).not.toBeNull();
  await retry.click();
  await expect(checkout.getByText('Pickup is closed right now.', { exact: false })).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(retry).toBeEnabled();
  await expect(
    checkout.getByRole('alert').filter({ hasText: 'Pickup is closed right now.' }),
  ).toContainText('Your previous request may already have reached TUX.');
  await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled();
  expect(
    await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
  ).toBe(prior);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  await expect(checkout.getByLabel('Order note (optional)')).toHaveValue(
    'Do not lose this original note',
  );
});

test('combo needs its available beverage before checkout, with inline guidance', async ({
  page,
}, info) => {
  const drinksCategory = catalog.categories.find((c) => c.slug === 'drinks')!.id;
  const beverage = catalog.products.find(
    (p) => p.categoryId === drinksCategory && p.active && p.priceMinor > 0,
  )!;
  await catalogFixture(page, () => ({
    ...catalog,
    products: catalog.products.map((p) =>
      p.id === comboId ? { ...p, priceMinor: 25000, soldOut: false } : p,
    ),
    comboBeverageOptions: [
      { comboProductId: comboId, beverageProductId: beverage.id, sortOrder: 0 },
    ],
  }));
  await page.goto('/menu');
  await addProduct(page, comboId);
  const bag = await openBag(page);
  await expect(bag.getByRole('alert')).toContainText('Select a beverage for every combo.');
  const checkout = bag.getByRole('button', { name: /^Checkout ·/ });
  await expect(checkout).toBeDisabled();
  await bag.screenshot({ path: info.outputPath('combo-inline-guidance.png') });
  await bag.getByRole('combobox', { name: 'Single Double beverage' }).selectOption(beverage.id);
  await expect(checkout).toBeEnabled();
});

test('published unlink of selected extra cannot silently change product customization', async ({
  page,
}, info) => {
  let updated = false;
  await catalogFixture(page, () =>
    updated
      ? {
          ...catalog,
          revision: 'b'.repeat(64),
          productModifierLinks: catalog.productModifierLinks.filter(
            (x) => x.productId !== productId || x.modifierId !== pattyModifier,
          ),
        }
      : catalog,
  );
  await page.goto('/menu', { waitUntil: 'networkidle' });
  await page.locator(`[data-product="${productId}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
  await expect(detail.getByRole('button', { name: 'Add · EGP 240', exact: true })).toBeEnabled();
  updated = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }),
  ).toHaveCount(0);
  await expect(detail.getByRole('alert')).toContainText('Extra choices changed.');
  await expect(detail.getByRole('button', { name: /^Add ·/ })).toBeDisabled();
  await detail.screenshot({ path: info.outputPath('stale-extra-protected.png') });
  await detail.getByRole('button', { name: 'Close dialog' }).click();
  await page.locator(`[data-product="${productId}"]`).click();
  await expect(detail.getByRole('button', { name: 'Add · EGP 180' })).toBeEnabled();
});
