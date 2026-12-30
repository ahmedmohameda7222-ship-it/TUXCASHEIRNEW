import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const product = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const paused = {
  ...catalog,
  revision: 'c'.repeat(64),
  ordering: { ...catalog.ordering, available: false, onlineOrdersPaused: true },
};
async function openCheckout(page: Page, respond: (route: Route) => Promise<void>) {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  let orderPosts = 0;
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, respond);
  await page.route(`${ordersUrl}**`, async (route) => {
    if (route.request().method() === 'POST') orderPosts++;
    await route.abort();
  });
  await page.addInitScript(() => {
    let visible = true;
    Object.defineProperty(document, 'hidden', { get: () => !visible });
    Object.defineProperty(document, 'visibilityState', {
      get: () => (visible ? 'visible' : 'hidden'),
    });
    Object.defineProperty(window, '__testCatalogVisible', {
      value: (next: boolean) => {
        visible = next;
        document.dispatchEvent(new Event('visibilitychange'));
      },
    });
  });
  await page.goto('/menu');
  await page.getByRole('searchbox', { name: 'Search menu' }).fill('TUXIFY Double');
  await page.locator(`[data-product="${product}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  await page
    .getByRole('dialog', { name: 'Your bag' })
    .getByRole('button', { name: /^Checkout ·/ })
    .click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01000000000');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeEnabled();
  return { checkout, orderPosts: () => orderPosts };
}
const reply = (route: Route, snapshot = catalog) =>
  route.fulfill({ json: snapshot, headers: cors });
async function visible(page: Page, value: boolean) {
  await page.evaluate(
    (value) =>
      (window as unknown as { __testCatalogVisible: (v: boolean) => void }).__testCatalogVisible(
        value,
      ),
    value,
  );
}

test('stalled catalogue read fails checkout closed while retaining cart and ignores late stale policy', async ({
  page,
}) => {
  let hold = false,
    started = false,
    policy = catalog;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fixture = await openCheckout(page, async (route) => {
    if (hold && !started) {
      started = true;
      await gate;
      try {
        await reply(route, catalog);
      } catch {
        /* old cancelled read */
      }
      return;
    }
    await reply(route, policy);
  });
  const { checkout } = fixture;
  try {
    hold = true;
    await page.clock.fastForward(15_500);
    await expect.poll(() => started).toBe(true);
    await page.clock.fastForward(10_500);
    await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled({
      timeout: 3000,
    });
    await expect(
      checkout.getByText("We couldn't confirm online ordering. Please try again."),
    ).toBeVisible();
    await expect(checkout.getByLabel('Your name')).toHaveValue('Fixture customer');
    await expect(checkout.getByLabel('Contact number')).toHaveValue('01000000000');
    // New authoritative pause must win even if the old available response arrives later.
    policy = paused;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Checking current menu availability…')).toHaveCount(0);
    await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled();
    release();
    await page.clock.fastForward(1000);
    await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled();
    policy = catalog;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(checkout.getByRole('button', { name: /^Place order ·/ })).toBeEnabled({
      timeout: 5000,
    });
    await expect(checkout.getByLabel('Your name')).toHaveValue('Fixture customer');
    expect(fixture.orderPosts()).toBe(0);
  } finally {
    release();
  }
});

test('real offline or hidden resume invalidates ordering until a new current catalogue is confirmed', async ({
  page,
  context,
}) => {
  let policy = catalog,
    reads = 0,
    hold = false,
    started = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fixture = await openCheckout(page, async (route) => {
    reads++;
    if (hold && !started) {
      started = true;
      await gate;
      try {
        await reply(route, catalog);
      } catch {
        /* old cancelled read */
      }
      return;
    }
    await reply(route, policy);
  });
  try {
    await context.setOffline(true);
    await expect(fixture.checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled({
      timeout: 3000,
    });
    const before = reads;
    await page.clock.fastForward(30_000);
    expect(reads).toBe(before);
    policy = paused;
    await context.setOffline(false);
    await expect.poll(() => reads).toBeGreaterThan(before);
    await expect(fixture.checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled();
    policy = catalog;
    await page.clock.fastForward(1000);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(fixture.checkout.getByRole('button', { name: /^Place order ·/ })).toBeEnabled();
    hold = true;
    await page.clock.fastForward(15_500);
    await expect.poll(() => started).toBe(true);
    await visible(page, false);
    policy = paused;
    await visible(page, true);
    await expect(page.getByText('Checking current menu availability…')).toHaveCount(0);
    await expect(fixture.checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled({
      timeout: 3000,
    });
    release();
    await page.clock.fastForward(1000);
    await expect(fixture.checkout.getByRole('button', { name: /^Place order ·/ })).toBeDisabled();
    await expect(fixture.checkout.getByLabel('Your name')).toHaveValue('Fixture customer');
    await expect(fixture.checkout.getByLabel('Contact number')).toHaveValue('01000000000');
    expect(fixture.orderPosts()).toBe(0);
  } finally {
    release();
  }
});

test('background focus refresh keeps pickup split choices and confirmed total visible without authorizing stale checkout', async ({
  page,
}, info) => {
  let reads = 0,
    hold = false,
    started = false,
    release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const fixture = await openCheckout(page, async (route) => {
    reads++;
    if (hold) {
      started = true;
      await gate;
    }
    await reply(route);
  });
  const { checkout } = fixture;
  try {
    await checkout.getByRole('button', { name: 'Split payment' }).click();
    await checkout.getByLabel('Cash amount (EGP)').fill('80');
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
    await checkout.getByLabel('Order note (optional)').fill('No extra salt');
    await page.clock.fastForward(1000);
    const before = reads;
    hold = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => started).toBe(true);
    await expect(checkout.getByRole('button', { name: 'Place order · EGP 180' })).toBeDisabled();
    await checkout.screenshot({ path: info.outputPath('refresh-held-checkout.png') });
    await expect(checkout.getByRole('button', { name: 'Split payment' })).toBeVisible();
    await expect(checkout.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
    await expect(checkout.getByLabel('InstaPay amount (EGP)')).toHaveValue('100');
    await expect(checkout.getByLabel('Order note (optional)')).toHaveValue('No extra salt');
    // A slow but still-current focus-triggered read must not be aborted by
    // redundant lifecycle hints merely because the short debounce elapsed.
    await page.clock.fastForward(1000);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await page.clock.runFor(250);
    expect(reads - before).toBe(1);
    release();
    await expect(checkout.getByRole('button', { name: 'Place order · EGP 180' })).toBeEnabled();
    expect(fixture.orderPosts()).toBe(0);
  } finally {
    release();
  }
});
