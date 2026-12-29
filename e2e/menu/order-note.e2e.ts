import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const orderUrl = 'https://orders.test/functions/v1/order-intake';
const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const NOTE = 'من غير ملح زيادة\nCut in half <b>please</b>';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const receipt = {
  schemaVersion: 1,
  requestId: '90000000-0000-4000-8000-000000000001',
  status: 'PENDING',
  orderNumber: 'ON-14',
  trackingToken: 'a'.repeat(64),
};

async function openBag(page: Page) {
  const bag =
    (page.viewportSize()?.width ?? 1440) <= 900
      ? page.getByRole('button', { name: 'View bag' })
      : page.getByRole('button', { name: 'Cart', exact: true });
  await bag.click();
}
async function addItem(page: Page) {
  await page.locator(`[data-product="${productId}"]`).click();
  await page
    .getByRole('dialog', { name: 'TUXIFY Double' })
    .getByRole('button', { name: /^Add ·/ })
    .click();
}
async function openCheckout(page: Page) {
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/functions/v1/catalog-public**', async (route) => { await qaDelay(); return route.fulfill({ json: catalog, headers: cors }); },
  );
  await page.goto('/order-now');
  await addItem(page);
  await openBag(page);
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Test Guest');
  await checkout.getByLabel('Contact number').fill('01012345678');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  return checkout;
}
const place = (page: Page) => page.getByRole('button', { name: /^Place order ·/ });

for (const width of [320, 390, 1440]) {
  test(`optional order note carries multiline text at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const checkout = await openCheckout(page);
    const sent: unknown[] = [];
    await page.route(orderUrl, async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      await qaDelay();
    sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: receipt, headers: cors });
    });
    const note = checkout.getByLabel('Order note (optional)');
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute('maxlength', '1000');
    await note.fill(`  ${NOTE}  `);
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`order-note-${width}.png`) });
    expect(await checkout.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
      (await checkout.boundingBox())!.width + 1,
    );
    await place(page).click();
    await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ orderNote: NOTE });
    expect(
      await page.evaluate(() => localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
    ).toBeNull();
  });
}

test('blank note is null, does not block checkout', async ({ page }) => {
  const checkout = await openCheckout(page);
  const sent: unknown[] = [];
  await page.route(orderUrl, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    await qaDelay();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: receipt, headers: cors });
  });
  await checkout.getByLabel('Order note (optional)').fill('   \n  ');
  await expect(place(page)).toBeEnabled();
  await place(page).click();
  await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
  expect(sent[0]).toMatchObject({ orderNote: null });
});

test('interrupted order retries the exact original note and idempotency key after reload', async ({
  page,
}) => {
  const checkout = await openCheckout(page);
  const sent: unknown[] = [];
  let releaseFirst!: () => void;
  const firstInFlight = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route(orderUrl, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    await qaDelay();
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) {
      await firstInFlight;
      return route.abort('failed');
    }
    return route.fulfill({ status: 202, json: receipt, headers: cors });
  });
  await checkout.getByLabel('Order note (optional)').fill(NOTE);
  await place(page).click();
  try {
    await expect.poll(() => sent.length).toBe(1);
    await expect(page.getByText('Sending your order. Please wait up to 15 seconds.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry previous order' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Clear previous attempt' })).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Boolean(localStorage.getItem('tux:menu:pending-online-order-attempt:v1')),
      ),
    ).toBe(true);
  } finally {
    releaseFirst();
  }
  await expect(page.getByRole('button', { name: 'Retry previous order' })).toBeEnabled();
  expect(sent).toHaveLength(1);
  await page.reload();
  await openBag(page);
  await page.getByRole('button', { name: 'Retry previous order' }).click();
  await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]).toMatchObject({ orderNote: NOTE });
});

test('note input is bounded and a new order starts with no previous note', async ({ page }) => {
  const checkout = await openCheckout(page);
  const sent: unknown[] = [];
  await page.route(orderUrl, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    await qaDelay();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: receipt, headers: cors });
  });
  await checkout.getByLabel('Order note (optional)').fill('N'.repeat(1001));
  await expect(checkout.getByLabel('Order note (optional)')).toHaveValue('N'.repeat(1000));
  await place(page).click();
  await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
  expect(sent[0]).toMatchObject({ orderNote: 'N'.repeat(1000) });
  await page.getByRole('button', { name: 'Start another order' }).click();
  await addItem(page);
  await openBag(page);
  await page.getByRole('button', { name: /^Checkout ·/ }).click();
  await expect(page.getByLabel('Order note (optional)')).toHaveValue('');
});
// Isolated benchmark only. Explicit fixture response delay, not live API latency.
const qaLatency = Number(process.env['TUX_QA_LATENCY'] || '0');
const qaDelay = () => new Promise<void>((resolve) => setTimeout(resolve, qaLatency));
test.beforeEach(async ({ page }, info) => {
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
