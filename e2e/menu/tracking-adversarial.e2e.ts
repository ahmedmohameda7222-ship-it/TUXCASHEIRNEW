import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const tokenA = 'a'.repeat(64),
  tokenB = 'b'.repeat(64);
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-expose-headers': 'retry-after',
};
async function prepare(
  page: Page,
  respond: (route: Route, token: string, count: number) => Promise<void>,
  multiple = false,
) {
  const checks: string[] = [];
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(
    ({ tokenA, tokenB, multiple }) => {
      localStorage.setItem(
        'tux-tracked-orders-v1',
        JSON.stringify([
          { orderNumber: 'ON-1', trackingToken: tokenA },
          ...(multiple ? [{ orderNumber: 'ON-2', trackingToken: tokenB }] : []),
        ]),
      );
      let visible = true;
      Object.defineProperty(document, 'hidden', { get: () => !visible });
      Object.defineProperty(document, 'visibilityState', {
        get: () => (visible ? 'visible' : 'hidden'),
      });
      Object.defineProperty(window, '__testTrackingVisible', {
        value: (next: boolean) => {
          visible = next;
          document.dispatchEvent(new Event('visibilitychange'));
        },
      });
    },
    { tokenA, tokenB, multiple },
  );
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: catalog, headers: cors }));
  await page.route(`${ordersUrl}**`, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    expect(body.action).toBe('TRACK_ORDER');
    expect(route.request().headers().authorization).toBeUndefined();
    checks.push(body.trackingToken);
    await respond(route, body.trackingToken, checks.length);
  });
  await page.goto('/track-order');
  await expect(page.getByRole('heading', { name: 'Track your order' })).toBeVisible();
  return checks;
}
function reply(route: Route, token: string, status: string) {
  return route.fulfill({
    json: {
      schemaVersion: 1,
      orderNumber: token === tokenA ? 'ON-1' : 'ON-2',
      status,
      updatedAt: new Date().toISOString(),
    },
    headers: cors,
  });
}
const statusLabel = (page: Page) => page.locator('.tracking-card .status-label');
async function visibility(page: Page, visible: boolean) {
  await page.evaluate(
    (visible) =>
      (window as unknown as { __testTrackingVisible: (v: boolean) => void }).__testTrackingVisible(
        visible,
      ),
    visible,
  );
}

test('guest tracking returns immediately on visible reconnect without duplicate requests', async ({
  page,
}) => {
  let phase = 'PREPARING';
  const checks = await prepare(page, (route, token) => reply(route, token, phase));
  await expect(statusLabel(page)).toHaveText('Approved · Preparing');
  await visibility(page, false);
  await page.clock.fastForward(45_000);
  expect(checks).toHaveLength(1);
  phase = 'READY_FOR_PICKUP';
  await visibility(page, true);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  await expect(statusLabel(page)).toHaveText('Ready for pickup', { timeout: 3000 });
  expect(checks).toHaveLength(2);
});

test('a tracking request that never responds times out and can be manually retried', async ({
  page,
}) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const checks = await prepare(page, async (route, token, count) => {
    if (count === 1) {
      await gate;
      try {
        await reply(route, token, 'PREPARING');
      } catch {
        /* cancelled old request */
      }
      return;
    }
    await reply(route, token, 'READY_FOR_PICKUP');
  });
  try {
    await expect(page.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    await page.clock.fastForward(12_000);
    await expect(
      page.getByRole('alert').filter({ hasText: 'Could not refresh order status' }),
    ).toBeVisible({ timeout: 3000 });
    const retry = page.getByRole('button', { name: 'Refresh status' });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(statusLabel(page)).toHaveText('Ready for pickup');
    expect(checks).toHaveLength(2);
  } finally {
    release();
  }
  await expect(statusLabel(page)).toHaveText('Ready for pickup');
});

test('already collected order can converge to Ready after a canonical Done undo', async ({
  page,
}) => {
  let phase = 'COLLECTED';
  const checks = await prepare(page, (route, token) => reply(route, token, phase));
  await expect(statusLabel(page)).toHaveText('Collected');
  phase = 'READY_FOR_PICKUP';
  await page.clock.fastForward(10_500);
  await expect(statusLabel(page)).toHaveText('Ready for pickup', { timeout: 3000 });
  expect(checks).toHaveLength(2);
});

test('rate-limited tracking respects cooldown during manual and lifecycle wake attempts', async ({
  page,
}) => {
  const checks = await prepare(
    page,
    (route, token, count) =>
      count === 1
        ? route.fulfill({
            status: 429,
            json: { error: 'tracking_rate_limited' },
            headers: { ...cors, 'retry-after': '30' },
          })
        : reply(route, token, 'READY_FOR_PICKUP'),
    true,
  );
  await expect(page.getByText('Too many status checks. Please try again shortly.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh status' })).toBeDisabled();
  await page.getByLabel('Choose an order').selectOption({ label: 'ON-2' });
  await expect(page.getByRole('button', { name: 'Refresh status' })).toBeDisabled();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  await page.clock.fastForward(10_000);
  expect(checks).toHaveLength(1);
  await page.clock.fastForward(20_500);
  await expect(statusLabel(page)).toHaveText('Ready for pickup');
  expect(checks).toEqual([tokenA, tokenB]);
});

test('switching tracked order ignores a delayed obsolete response', async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prepare(
    page,
    async (route, token) => {
      if (token === tokenA) {
        await gate;
        try {
          await reply(route, token, 'CANCELLED');
        } catch {
          /* cancelled outdated request */
        }
        return;
      }
      await reply(route, token, 'READY_FOR_PICKUP');
    },
    true,
  );
  try {
    await page.getByLabel('Choose an order').selectOption({ label: 'ON-2' });
    await expect(statusLabel(page)).toHaveText('Ready for pickup');
  } finally {
    release();
  }
  await expect(page.locator('.tracking-number')).toHaveText('ON-2');
  await expect(statusLabel(page)).toHaveText('Ready for pickup');
});

test('offline tracking pauses automatic requests, retains confirmed status and catches up on real online event', async ({
  page,
  context,
}) => {
  let phase = 'PREPARING';
  const checks = await prepare(page, (route, token) => reply(route, token, phase));
  await expect(statusLabel(page)).toHaveText('Approved · Preparing');
  await context.setOffline(true);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Showing the last confirmed status' }),
  ).toBeVisible();
  phase = 'READY_FOR_PICKUP';
  await page.clock.fastForward(30_000);
  expect(checks).toHaveLength(1);
  await context.setOffline(false);
  await expect(statusLabel(page)).toHaveText('Ready for pickup', { timeout: 3000 });
  expect(checks).toHaveLength(2);
});

test('immutable rejected status stops periodic background checks', async ({ page }) => {
  const checks = await prepare(page, (route, token) => reply(route, token, 'REJECTED'));
  await expect(statusLabel(page)).toHaveText('Order rejected');
  await page.clock.fastForward(60_000);
  expect(checks).toHaveLength(1);
});

test('two guest orders have the same daily ON-1 display but isolated capabilities and UI selection', async ({
  page,
}) => {
  await page.addInitScript(
    ({ tokenA, tokenB }) => {
      localStorage.setItem(
        'tux-tracked-orders-v1',
        JSON.stringify([
          { orderNumber: 'ON-1', trackingToken: tokenA, rememberedAt: '2026-12-27T15:00:00Z' },
          { orderNumber: 'ON-1', trackingToken: tokenB, rememberedAt: '2026-12-28T15:00:00Z' },
        ]),
      );
    },
    { tokenA, tokenB },
  );
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: catalog, headers: cors }));
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let firstRead = false;
  await page.route(`${ordersUrl}**`, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    if (body.trackingToken === tokenA) {
      firstRead = true;
      await gate;
    }
    try {
      await route.fulfill({
        json: {
          schemaVersion: 1,
          orderNumber: 'ON-1',
          status: body.trackingToken === tokenA ? 'CANCELLED' : 'READY_FOR_PICKUP',
          updatedAt: new Date().toISOString(),
        },
        headers: cors,
      });
    } catch {
      /* old capability read aborted */
    }
  });
  await page.goto('/track-order');
  await expect.poll(() => firstRead).toBe(true);
  const select = page.getByLabel('Choose an order');
  await expect(select.locator('option')).toHaveCount(2);
  expect(await select.locator('option').allTextContents()).toEqual(
    expect.arrayContaining([
      expect.stringContaining('27 Dec 2026'),
      expect.stringContaining('28 Dec 2026'),
    ]),
  );
  expect(
    await select
      .locator('option')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('value'))),
  ).toEqual(['0', '1']);
  try {
    await select.selectOption('1');
    await expect(statusLabel(page)).toHaveText('Ready for pickup');
  } finally {
    release();
  }
  await expect(page.locator('.tracking-number')).toHaveText('ON-1');
  await expect(statusLabel(page)).toHaveText('Ready for pickup');
  await expect(page.getByRole('button', { name: 'View receipt' })).toHaveCount(0);
});

test('confirmed tracking milestones are green including current and final', async ({
  page,
}, info) => {
  let phase = 'SUBMITTED';
  await prepare(page, (route, token) => reply(route, token, phase));
  for (const [index, next] of [
    'SUBMITTED',
    'PREPARING',
    'READY_FOR_PICKUP',
    'COLLECTED',
  ].entries()) {
    if (index > 0) {
      phase = next;
      await page.clock.fastForward(11_000);
    }
    await expect(page.locator('.stage.current .circle')).toHaveCSS(
      'background-color',
      'rgb(27, 120, 70)',
    );
    await expect(page.locator('.stage.done')).toHaveCount(index);
    await expect(page.locator('.stage.current')).toHaveCount(1);
    await expect(page.locator('.stage.current')).toHaveAttribute('aria-current', 'step');
    if (index === 0) {
      await expect(page.getByText('Awaiting approval from the kitchen.')).toBeVisible();
      await expect(page.getByText('Not ready for pickup yet.')).toBeVisible();
      await expect(page.getByText('Not collected yet.')).toBeVisible();
      await expect(page.getByText('The kitchen has accepted your order.')).toHaveCount(0);
    }
    if (index === 1) {
      await expect(page.getByText('The kitchen has accepted your order.')).toBeVisible();
      await expect(page.getByText('Not ready for pickup yet.')).toBeVisible();
    }
    if (index === 3) await expect(page.getByText('Not collected yet.')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('tracking-' + next + '.png') });
  }
});
