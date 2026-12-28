import { expectPendingFixtureEndDay } from './end-day-fixture-ack';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  seedBrowserFallback,
  waitForActiveShell,
  DATABASE,
  SHOP,
} from './worker-system-color-test-helpers';

async function setup(page: Page) {
  await page
    .context()
    .route('**/*', (r) =>
      new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort(),
    );
  await seedBrowserFallback(page);
  await page.evaluate(
    async ({ dbName, shopId }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(dbName);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('inventoryItems', 'readwrite');
        for (const [id, name, unitLabel] of [
          ['60000000-0000-4000-8000-000000000004', 'Fries Bulk Bag', 'bag'],
          ['60000000-0000-4000-8000-000000000005', 'Packaging Box', 'box'],
        ])
          tx.objectStore('inventoryItems').put({
            id,
            name,
            unitLabel,
            shopId,
            active: true,
            trackingMode: 'BULK_MANUAL',
          });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { dbName: DATABASE, shopId: SHOP },
  );
  await page.goto('/');
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);
}
async function go(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true });
  if (!(await button.isVisible()))
    await page.getByRole('button', { name: 'More', exact: true }).click();
  await button.click();
}
async function shot(page: Page, info: TestInfo, label: string) {
  const dir = process.env.TUX_WORKSPACES_EVIDENCE;
  if (dir) mkdirSync(dir, { recursive: true });
  await page.screenshot({
    path: dir ? join(dir, label + '.png') : info.outputPath(label + '.png'),
    animations: 'disabled',
    caret: 'hide',
  });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
}
test('capture baseline and revised Orders Board, Expense form and Bulk Stock exact fixture', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await setup(page);
  await go(page, 'Orders Board');
  await expect(page.getByRole('heading', { name: 'Orders Board' })).toBeVisible();
  await expect(page.getByText('0 waiting', { exact: false })).toBeVisible();
  await shot(page, info, 'board-320-top');
  await page.getByRole('tab', { name: /Returned/ }).click();
  await shot(page, info, 'board-320-returned');
  await page.setViewportSize({ width: 390, height: 844 });
  await go(page, 'Expenses');
  await expect(page.getByRole('heading', { name: 'Expenses' })).toBeVisible();
  await shot(page, info, 'expenses-390-empty');
  await page.getByLabel('Description').fill('Packaging bags');
  await page.getByLabel('Amount').fill('25');
  await page.getByLabel('Amount').blur();
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await page.getByLabel(/Note/).fill('Test retained note');
  await page.getByRole('button', { name: 'Note added' }).click();
  await expect(page.getByLabel(/Note/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Note added' }).click();
  await expect(page.getByLabel(/Note/)).toHaveValue('Test retained note');
  await page.getByRole('button', { name: 'Note added' }).click();
  await page.getByRole('button', { name: 'Add Expense', exact: true }).click();
  await expect(page.getByText('Packaging bags', { exact: true })).toBeVisible();
  await expect(page.getByText('Test retained note')).toBeVisible();
  await shot(page, info, 'expenses-390-populated');
  await go(page, 'Bulk Stock');
  await expect(page.getByRole('heading', { name: 'Bulk Stock' })).toBeVisible();
  const stock = page.locator('.bulk-stock-card').filter({ hasText: 'Fries Bulk Bag' });
  await expect(stock).toBeVisible();
  await shot(page, info, 'stock-390-top');
  await stock.getByRole('button', { name: 'Add Stock' }).click();
  const dialog = page.getByRole('dialog', { name: /Add Stock — Fries Bulk Bag/ });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Whole units received').fill('2');
  await shot(page, info, 'stock-390-conversion');
  await dialog.getByRole('button', { name: 'Add Stock' }).click();
  await expect(stock.locator('.bulk-stock-balance')).toContainText('2');
  await stock.getByRole('button', { name: 'Finished 1 bag' }).click();
  await expect(stock.locator('.bulk-stock-balance')).toContainText('1');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(stock.locator('.bulk-stock-balance')).toContainText('2');
  await shot(page, info, 'stock-390-after-undo');
  await noOverflow(page);
});
test('Bulk Stock disables Finished at zero, accepts one receipt and refuses an extra decrement', async ({
  page,
}, info) => {
  await setup(page);
  await go(page, 'Bulk Stock');
  const card = page.locator('.bulk-stock-card').filter({ hasText: 'Fries Bulk Bag' });
  const finish = card.getByRole('button', { name: 'Finished 1 bag' });
  await expect(finish).toBeDisabled();
  await card.getByRole('button', { name: 'Add Stock' }).click();
  const dialogue = page.getByRole('dialog', { name: /Add Stock — Fries Bulk Bag/ });
  await dialogue.getByLabel('Whole units received').fill('1');
  await dialogue.getByRole('button', { name: 'Add Stock' }).click();
  await expect(finish).toBeEnabled();
  await finish.click();
  await expect(card.locator('.bulk-stock-balance')).toContainText('0');
  await expect(finish).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Add Stock' })).toBeEnabled();
  await shot(page, info, 'bulk-stock-zero-guard');
  await noOverflow(page);
});
test('compact inbox summary retains real retry and stock title is separate from product', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await setup(page);
  await go(page, 'Orders Board');
  await expect(page.getByText('Refresh failed. Showing saved inbox.')).toBeVisible();
  const inbox = page.getByRole('region', { name: 'Incoming web orders' });
  expect((await inbox.boundingBox())!.height).toBeLessThan(150);
  await expect(inbox.getByRole('button', { name: 'Retry' })).toBeVisible();
  await inbox.getByRole('button', { name: 'Retry' }).click();
  await expect(inbox.getByText('Refresh failed. Showing saved inbox.')).toBeVisible();
  await shot(page, info, 'board-320-retry');
  await go(page, 'Bulk Stock');
  const stock = page.locator('.bulk-stock-card').filter({ hasText: 'Fries Bulk Bag' });
  await stock.getByRole('button', { name: 'Add Stock' }).click();
  const modal = page.getByRole('dialog', { name: /Add Stock — Fries Bulk Bag/ });
  await expect(modal.getByRole('heading', { name: 'Add Stock', exact: true })).toBeVisible();
  await expect(modal.getByText('Fries Bulk Bag', { exact: true })).toBeVisible();
  await modal.getByLabel('Whole units received').fill('2');
  await expect(modal.getByRole('status')).toContainText('2 bag');
  await shot(page, info, 'stock-320-conversion');
});
test('End Day count hides expected, variance rows require reason, and close remains guarded', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.getByRole('button', { name: /Demo Worker One/ }).click();
  await page.getByRole('menuitem', { name: 'End Day' }).click();
  const dialog = page.getByRole('dialog', { name: 'End Day' });
  await expect(dialog.getByRole('heading', { name: 'Enter actual Cash' })).toBeVisible();
  await expect(dialog.getByText('Expected', { exact: true })).toHaveCount(0);
  await dialog.getByLabel('Actual Cash').fill('15');
  await dialog.getByLabel('Actual Cash').blur();
  await dialog.getByRole('button', { name: 'Reveal Reconciliation' }).click();
  await expect(dialog.getByText('Final Closing Summary')).toBeVisible();
  await expect(dialog.getByText('Expected', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Counted', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Difference', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close Business Day' })).toBeDisabled();
  await shot(page, info, 'endday-390-variance');
  await dialog.getByLabel('Variance reason').fill('Physical cash count');
  await expect(dialog.getByRole('button', { name: 'Close Business Day' })).toBeEnabled();
  await page.setViewportSize({ width: 320, height: 640 });
  await dialog.getByRole('button', { name: 'Close Business Day' }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: 'Close Business Day' })).toBeInViewport();
  await shot(page, info, 'endday-320-confirmation');
  await noOverflow(page);
  await page.route('**/api/operations-sync', (route) =>
    route.fulfill({ status: 503, json: { error: 'fixture_offline' } }),
  );
  await dialog.getByRole('button', { name: 'Close Business Day' }).click();
  await expect(dialog.getByRole('heading', { name: 'End Day saved on this device' })).toBeVisible();
  await expectPendingFixtureEndDay(page);
});

test('saved populated inbox expands, collapses and survives retry without losing pending authority', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.evaluate(async (shopId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('tux-operations-v2-online-order-inbox', 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('requests')) {
          const store = req.result.createObjectStore('requests', {
            keyPath: ['shopId', 'requestId'],
          });
          store.createIndex('shopCreated', ['shopId', 'createdAt', 'requestId']);
        }
        if (!req.result.objectStoreNames.contains('accepted'))
          req.result.createObjectStore('accepted', { keyPath: ['shopId', 'requestId'] });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite');
      tx.objectStore('requests').put({
        requestId: '33333333-3333-4333-8333-333333333333',
        shopId,
        status: 'PENDING',
        catalogRevision: 'a'.repeat(64),
        fulfillmentPreference: 'PICKUP',
        paymentPreference: 'CASH',
        customerName: 'Ahmed Online عميل طويل الاسم للتجربة',
        normalizedPhone: '01012345678',
        deliveryAddress: null,
        requestedShopId: shopId,
        deliveryZoneId: null,
        deliveryZoneName: null,
        deliveryFeeMinor: null,
        deliveryMinimumOrderMinor: null,
        deliveryFallbackUsed: false,
        trustedItems: [
          {
            productId: '40000000-0000-4000-8000-000000000001',
            productName: 'Single Smashed Patty',
            unitPriceMinor: 12000,
            quantity: 1,
            modifiers: [],
            comboBeverage: null,
            note: null,
          },
        ],
        itemsSubtotalMinor: 12000,
        orderNote: 'Pickup please',
        createdAt: '2026-12-27T10:00:00.000Z',
        processingOrderId: null,
        processingStartedAt: null,
        processingExpiresAt: null,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, SHOP);
  await go(page, 'Orders Board');
  const inbox = page.getByRole('region', { name: 'Incoming web orders' });
  await expect(inbox.getByText('1 waiting', { exact: true })).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Review inbox' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(inbox.getByText('Ahmed Online عميل طويل الاسم للتجربة')).toBeHidden();
  await inbox.getByRole('button', { name: 'Review inbox' }).click();
  await expect(inbox.getByText('Ahmed Online عميل طويل الاسم للتجربة')).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  await shot(page, info, 'board-390-saved-populated');
  await inbox.getByRole('button', { name: 'Hide details' }).click();
  await expect(inbox.getByRole('button', { name: 'Review inbox' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(inbox.getByText('Ahmed Online عميل طويل الاسم للتجربة')).toBeHidden();
  await inbox.getByRole('button', { name: 'Retry' }).click();
  await expect(inbox.getByText('Refresh failed. Showing saved inbox.')).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Review inbox' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await shot(page, info, 'board-390-saved-collapsed');
  await inbox.getByRole('button', { name: 'Review inbox' }).click();
  await expect(inbox.getByText('Ahmed Online عميل طويل الاسم للتجربة')).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Review', exact: true })).toBeEnabled();
});

test('workspace responsive matrix keeps statuses, ledger and physical rows reachable across widths', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await go(page, 'Expenses');
  const long = 'Packaging and supplies مواد تغليف وأكياس ورقية للمطعم';
  await page.getByLabel('Description').fill(long);
  await page.getByLabel('Amount').fill('12345.67');
  await page.getByLabel('Amount').blur();
  await page.getByRole('button', { name: 'Add Expense', exact: true }).click();
  await expect(page.getByText(long, { exact: true })).toBeVisible();
  for (const width of [320, 360, 375, 390, 430, 768, 1024, 1280, 1440]) {
    const height = width <= 360 ? 640 : width === 375 ? 812 : width <= 430 ? 844 : 960;
    await page.setViewportSize({ width, height });
    for (const area of ['Orders Board', 'Expenses', 'Bulk Stock']) {
      await go(page, area);
      const main = page
        .getByRole('main')
        .filter({ has: page.getByRole('heading', { name: area, exact: true }) });
      await expect(main).toBeVisible();
      await noOverflow(page);
      if (area === 'Orders Board') {
        for (const status of ['Active', 'Done', 'Cancelled', 'Returned']) {
          const tab = page.getByRole('tab', { name: new RegExp('^' + status) });
          await tab.scrollIntoViewIfNeeded();
          const rect = await tab.boundingBox();
          expect(rect!.height).toBeGreaterThanOrEqual(44);
          expect(rect!.width).toBeGreaterThanOrEqual(44);
          expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
      } else if (area === 'Expenses') {
        const row = page.locator('.expense-row').filter({ hasText: long });
        await expect(row).toBeVisible();
        await row.scrollIntoViewIfNeeded();
        await expect(row.getByText('EGP 12,345.67', { exact: true })).toBeVisible();
        expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      } else {
        const last = page.locator('.bulk-stock-card').last();
        await last.scrollIntoViewIfNeeded();
        await expect(last.getByRole('button', { name: 'Finished 1 box' })).toBeVisible();
      }
      await shot(page, info, 'matrix-' + area.toLowerCase().replaceAll(' ', '-') + '-' + width);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  for (const area of ['Orders Board', 'Expenses', 'Bulk Stock']) {
    await go(page, area);
    await noOverflow(page);
    await shot(page, info, 'dark-' + area.toLowerCase().replaceAll(' ', '-') + '-390');
  }
  // 200% root text proxy and keyboard-sized viewport, not a physical phone.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await page.setViewportSize({ width: 390, height: 640 });
  for (const area of ['Orders Board', 'Expenses', 'Bulk Stock']) {
    await go(page, area);
    const main = page
      .getByRole('main')
      .filter({ has: page.getByRole('heading', { name: area, exact: true }) });
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, info, 'large-text-' + area.toLowerCase().replaceAll(' ', '-') + '-390');
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await go(page, 'Expenses');
  await noOverflow(page);
  await page.getByLabel('Description').focus();
  await page.getByLabel('Description').fill('Keyboard proxy draft');
  await page.setViewportSize({ width: 390, height: 420 });
  await page.getByLabel('Description').scrollIntoViewIfNeeded();
  await expect(page.getByLabel('Description')).toHaveValue('Keyboard proxy draft');
  await shot(page, info, 'expenses-keyboard-height');
});

test('Board at 320px dark and 200% root text keeps all status words and controls inside workspace', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await setup(page);
  await go(page, 'Orders Board');
  const statusGrid = page.locator('.orders-board-shell .board-tabs');
  const columnCount = () =>
    statusGrid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(await columnCount()).toBe(2);
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.style.fontSize = '32px';
  });
  // At double-size text, reserve a full row per status rather than depend on font metrics.
  expect(await columnCount()).toBe(1);
  const main = page.locator('.orders-board-shell');
  const metrics = await main.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const offenders = [...el.querySelectorAll<HTMLElement>('*')]
      .filter((n) => {
        const x = n.getBoundingClientRect();
        return x.width > 0 && (x.right > r.right + 1 || n.scrollWidth > n.clientWidth + 1);
      })
      .map((n) => ({
        name: n.textContent?.trim().slice(0, 40),
        className: n.className,
        width: n.clientWidth,
        scrollWidth: n.scrollWidth,
      }));
    return {
      mainWidth: el.clientWidth,
      mainScroll: el.scrollWidth,
      documentWidth: document.documentElement.scrollWidth,
      offenders,
    };
  });
  console.log(JSON.stringify(metrics));
  await shot(page, info, 'board-320-dark-large-text-top');
  expect(metrics.mainScroll).toBeLessThanOrEqual(metrics.mainWidth + 1);
  for (const status of ['Active', 'Done', 'Cancelled', 'Returned']) {
    const tab = main.getByRole('tab', { name: new RegExp('^' + status) });
    await tab.scrollIntoViewIfNeeded();
    const geometry = await tab.evaluate((el) => {
      const box = el.getBoundingClientRect(),
        range = document.createRange();
      range.selectNodeContents(el);
      return {
        w: box.width,
        h: box.height,
        textFits: [...range.getClientRects()]
          .filter((r) => r.width > 0)
          .every((r) => r.left >= box.left - 1 && r.right <= box.right + 1),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(geometry.w).toBeGreaterThanOrEqual(44);
    expect(geometry.h).toBeGreaterThanOrEqual(44);
    expect(geometry.textFits, status).toBe(true);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
  }
  await shot(page, info, 'board-320-dark-large-text-statuses');
});

test('strict long unbroken bilingual values remain fully reachable in Board card and detail and Expense row', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await setup(page);
  await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  const cart = page.locator('.desktop-cart-wrap');
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Placed order #\d+/ })).toBeVisible();
  const long = 'UnbrokenProductTitleVeryLong'.repeat(7) + 'عميلطويلالاسم'.repeat(6);
  const note = 'KitchenNoteWithoutSpaces'.repeat(8);
  await page.evaluate(
    async ({ dbName, long, note }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(dbName);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('orders', 'readwrite');
        const store = tx.objectStore('orders');
        const req = store.getAll();
        req.onsuccess = () => {
          const order = req.result[0];
          if (!order) {
            reject(new Error('Fixture order absent'));
            return;
          }
          store.put({
            ...order,
            orderNote: note,
            items: order.items.map((item: { productName: string; itemNote: string | null }) => ({
              ...item,
              productName: long,
              itemNote: note,
            })),
          });
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { dbName: DATABASE, long, note },
  );
  await page.reload();
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  await waitForActiveShell(page);
  await go(page, 'Expenses');
  const expense = 'PackagingWithoutAnySpaces'.repeat(6);
  await page.getByLabel('Description').fill(expense);
  await page.getByLabel('Amount').fill('12345.67');
  await page.getByLabel('Amount').blur();
  await page.getByRole('button', { name: 'Add Expense', exact: true }).click();
  await expect(page.getByText(expense, { exact: true })).toBeVisible();
  for (const theme of ['light', 'dark'])
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 960 });
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        theme,
      );
      await go(page, 'Orders Board');
      const card = page.locator('.active-order-card').filter({ hasText: long });
      await expect(card).toBeVisible();
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await noOverflow(page);
      await shot(page, info, `long-board-${width}-${theme}`);
      await card.locator('.active-card-main').click();
      const drawer = page.locator('.board-drawer');
      await expect(drawer.getByText(long, { exact: true })).toBeVisible();
      expect(await drawer.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await shot(page, info, `long-drawer-${width}-${theme}`);
      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      await go(page, 'Expenses');
      const row = page.locator('.expense-row').filter({ hasText: expense });
      await expect(row.getByText('EGP 12,345.67', { exact: true })).toBeVisible();
      expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await noOverflow(page);
      await shot(page, info, `long-expense-${width}-${theme}`);
    }
});

test('delayed revision read cannot overwrite online review claim or clear payment input', async ({
  page,
}, info) => {
  await setup(page);
  const requestId = '33333333-3333-4333-8333-333333333338';
  const orderId = '66666666-6666-4666-8666-666666666668';
  const deviceId = '77777777-7777-4777-8777-777777777778';
  const pending = {
    requestId,
    onlineOrderNumber: 'ON-1234',
    shopId: SHOP,
    status: 'PENDING',
    catalogRevision: 'a'.repeat(64),
    fulfillmentPreference: 'PICKUP',
    paymentPreference: 'CASH',
    customerName: 'Race Fixture Customer',
    normalizedPhone: '01012345678',
    deliveryAddress: null,
    requestedShopId: SHOP,
    deliveryZoneId: null,
    deliveryZoneName: null,
    deliveryFeeMinor: null,
    deliveryMinimumOrderMinor: null,
    deliveryFallbackUsed: false,
    trustedItems: [
      {
        productId: '40000000-0000-4000-8000-000000000001',
        productName: 'Single Smashed Patty',
        unitPriceMinor: 12000,
        quantity: 1,
        modifiers: [],
        comboBeverage: null,
        note: null,
      },
    ],
    itemsSubtotalMinor: 12000,
    orderNote: null,
    createdAt: new Date().toISOString(),
    processingOrderId: null,
    processingStartedAt: null,
    processingExpiresAt: null,
    processingDeviceId: null,
    reservationOriginDeviceId: null,
  };
  const processing = {
    ...pending,
    status: 'PROCESSING',
    processingOrderId: orderId,
    processingStartedAt: new Date().toISOString(),
    processingExpiresAt: '2099-12-31T00:00:00.000Z',
    processingDeviceId: deviceId,
    reservationOriginDeviceId: deviceId,
  };
  let claims = 0,
    reads = 0,
    releaseDelayed!: () => void;
  const delayed = new Promise<void>((resolve) => {
    releaseDelayed = resolve;
  });
  let delayedStarted = false;
  await page.route('**/api/online-order-operations*', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ action: 'CLAIM', requestId });
      claims++;
      return route.fulfill({ json: { schemaVersion: 1, ...processing } });
    }
    reads++;
    if (reads === 2) {
      delayedStarted = true;
      await delayed;
      return route.fulfill({ json: { schemaVersion: 1, requests: [pending] } });
    }
    return route.fulfill({ json: { schemaVersion: 1, requests: [claims ? processing : pending] } });
  });
  await go(page, 'Orders Board');
  const inbox = page.getByRole('region', { name: 'Incoming web orders' });
  await expect(inbox.getByText('1 waiting', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Review inbox' }).click();
  await expect(inbox.getByText('ON-1234 · Race Fixture Customer')).toBeVisible();
  await shot(page, info, `online-reference-inbox-${info.project.name}`);
  await page.evaluate(
    (shopId) =>
      window.dispatchEvent(
        new CustomEvent('tux:canonical-projection-changed', {
          detail: { shopId, kind: 'ONLINE_ORDERS' },
        }),
      ),
    SHOP,
  );
  await expect.poll(() => delayedStarted).toBe(true);
  await inbox.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(inbox.getByText('In review', { exact: true })).toBeVisible();
  const fulfillment = inbox.getByLabel('Fulfillment type');
  await fulfillment.selectOption({ label: 'Take Away' });
  await inbox.getByLabel('Payment method').selectOption({ label: 'Cash' });
  await inbox.getByLabel('Cash received').fill('140');
  const delayedResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/online-order-operations?') && response.status() === 200,
  );
  releaseDelayed();
  await delayedResponse;
  // Check again after the stale response has been consumed.
  await expect(inbox.getByLabel('Cash received')).toHaveValue('140');
  await expect(inbox.getByText('In review', { exact: true })).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Accept in POS' })).toBeEnabled();
  await inbox.getByRole('button', { name: 'Accept in POS' }).click();
  await expect(inbox.getByText('Canonical order placed locally')).toBeVisible();
  expect(claims).toBe(1);
  await go(page, 'Orders');
  await go(page, 'Orders Board');
  const card = page.locator('.active-order-card').filter({ hasText: 'ON-1234' });
  await expect(card).toBeVisible();
  await expect(card.getByText('POS #1')).toBeVisible();
  await shot(page, info, `online-reference-board-${info.project.name}`);
  await page.getByPlaceholder('Search order #').fill('on-1234');
  await expect(page.locator('.history-row').filter({ hasText: 'ON-1234' })).toBeVisible();
  await page.getByPlaceholder('Search order #').fill('');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Ready for pickup', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeVisible();
  await expect(card.getByText('ON-1234', { exact: true })).toBeVisible();
  await noOverflow(page);
  await shot(page, info, `online-reference-ready-${info.project.name}`);
  await card.getByRole('button', { name: 'Mark Done', exact: true }).click();
  await page.getByRole('tab', { name: /Done/ }).click();
  await expect(page.locator('.history-row').filter({ hasText: 'ON-1234' })).toBeVisible();
});
