import { installFixtureEndDayReceipts, expectFixtureEndDayReceipts } from './end-day-fixture-ack';
import { expect, test, type Page } from '@playwright/test';
import type {
  Expense,
  InventoryMovement,
  OrderSnapshot,
  OutboxEvent,
  Reconciliation,
} from '../packages/domain/src/models';
import {
  CATEGORY,
  DATABASE,
  ORDER_TYPE,
  PAYMENT,
  PRODUCT,
  SHOP,
  WORKER,
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
} from './worker-system-color-test-helpers';

const DIGITAL = '80000000-0000-4000-8000-000000000002';
const DELIVERY = '70000000-0000-4000-8000-000000000002';
const ZONE = '90000000-0000-4000-8000-000000000001';
const INGREDIENT = '60000000-0000-4000-8000-000000000001';
const CHEESE = '50000000-0000-4000-8000-000000000001';

async function seedBusiness(page: Page) {
  await seedBrowserFallback(page);
  const base = minimalConfiguration().snapshot;
  await page.evaluate(
    async ({ snapshot, ingredient, worker, shop }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('tux-operations-v2');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(
            ['configurationSnapshots', 'inventoryItems', 'inventoryMovements'],
            'readwrite',
          );
          tx.objectStore('configurationSnapshots').put(snapshot);
          tx.objectStore('inventoryItems').put({
            id: ingredient,
            shopId: shop,
            name: 'Beef / لحم',
            unitLabel: 'kg',
            trackingMode: 'RECIPE_TRACKED',
            active: true,
            lowStockThresholdMicros: 125_000,
          });
          tx.objectStore('inventoryMovements').put({
            id: 'b0000000-0000-4000-8000-000000000001',
            shopId: shop,
            businessDayId: null,
            itemId: ingredient,
            movementType: 'ADMIN_ADJUSTMENT',
            quantityDeltaMicros: 5_000_000,
            reservedDeltaMicros: 0,
            idempotencyKey: 'fixture-opening-stock',
            workerId: worker,
            orderId: null,
            createdAt: '2026-08-20T03:00:00.000Z',
            compensatesMovementId: null,
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    {
      snapshot: {
        ...base,
        categories: [{ id: CATEGORY, shopId: SHOP, name: 'Burgers', sortOrder: 0, active: true }],
        modifiers: [
          {
            id: CHEESE,
            shopId: SHOP,
            name: 'Extra Cheese',
            priceMinor: 2_000,
            standaloneProductId: null,
            active: true,
            sortOrder: 0,
          },
        ],
        productModifierLinks: [
          { shopId: SHOP, productId: PRODUCT, modifierId: CHEESE, maxQuantity: 2, sortOrder: 0 },
        ],
        recipeLines: [
          {
            shopId: SHOP,
            productId: PRODUCT,
            inventoryItemId: INGREDIENT,
            quantityMicros: 125_000,
          },
        ],
        orderTypes: [
          {
            id: ORDER_TYPE,
            shopId: SHOP,
            name: 'Take Away',
            behavior: 'TAKE_AWAY',
            sortOrder: 0,
            active: true,
          },
          {
            id: DELIVERY,
            shopId: SHOP,
            name: 'Delivery',
            behavior: 'DELIVERY',
            sortOrder: 1,
            active: true,
          },
        ],
        paymentMethods: [
          {
            id: PAYMENT,
            shopId: SHOP,
            displayName: 'Cash',
            logicType: 'CASH',
            requiresReconciliation: true,
            sortOrder: 0,
            active: true,
          },
          {
            id: DIGITAL,
            shopId: SHOP,
            displayName: 'Instapay',
            logicType: 'DIGITAL',
            requiresReconciliation: true,
            sortOrder: 1,
            active: true,
          },
        ],
        deliveryZones: [
          { id: ZONE, shopId: SHOP, name: 'Qa zone', feeMinor: 3_500, sortOrder: 0, active: true },
        ],
      },
      ingredient: INGREDIENT,
      worker: WORKER,
      shop: SHOP,
    },
  );
}

async function persisted(page: Page) {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction(
        [
          'orders',
          'inventoryMovements',
          'expenses',
          'outboxEvents',
          'reconciliations',
          'businessDays',
        ],
        'readonly',
      );
      const read = <T>(store: string) =>
        new Promise<T[]>((resolve, reject) => {
          const request = tx.objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const [orders, movements, expenses, outbox, reconciliations, days] = await Promise.all([
        read<OrderSnapshot>('orders'),
        read<InventoryMovement>('inventoryMovements'),
        read<Expense>('expenses'),
        read<OutboxEvent>('outboxEvents'),
        read<Reconciliation>('reconciliations'),
        read<{ status: string }>('businessDays'),
      ]);
      return { orders, movements, expenses, outbox, reconciliations, days };
    } finally {
      db.close();
    }
  }, DATABASE);
}

async function openCart(page: Page) {
  await page.getByRole('button', { name: /Review & pay/i }).click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await expect(cart).toBeVisible();
  return cart;
}

async function closeCart(page: Page) {
  const close = page
    .locator('.mobile-cart-overlay')
    .getByRole('button', { name: 'Close', exact: true });
  if (await close.isVisible()) await close.click();
}

async function openBoard(page: Page) {
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: /^(Orders Board|Board)$/ })
    .click();
}

async function deliveryOrder(page: Page, name: string, expectedNo: number) {
  await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  const cart = await openCart(page);
  await cart.getByRole('button', { name: 'Delivery', exact: true }).click();
  await cart
    .getByLabel('Contact number', { exact: true })
    .fill(name.startsWith('Successful') ? '01012345678' : '01012345679');
  await cart.getByLabel('Contact number', { exact: true }).blur();
  await cart.getByLabel('Customer name').fill(name);
  await cart.getByLabel('Customer name').blur();
  await cart.getByLabel('Full address').fill('Fixture address, Cairo');
  await cart.getByLabel('Full address').blur();
  await cart.getByLabel('Zone').selectOption({ value: ZONE });
  await expect(cart.getByLabel('Zone')).toHaveValue(ZONE);
  await cart.getByRole('button', { name: 'Instapay', exact: true }).click();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: `Placed order POS-${expectedNo}` }),
  ).toBeVisible();
  await closeCart(page);
}

test('phone checkout, split debit, deferred delivery and closing retain exactly one durable fact per action', async ({
  page,
  context,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'mobile-browser-fallback',
    'Phone regression; independent desktop suite retained',
  );
  // No external traffic or real customer messages. The test only uses the local fixture app.
  await page.route(/.*/, async (route) => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await seedBusiness(page);
  await page.goto('/');
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(() =>
    document.querySelector('.welcome-action,[aria-label="Operations"]'),
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Customize', exact: true }).click();
  await page.getByRole('button', { name: 'Add one Extra Cheese' }).click();
  await page.getByRole('button', { name: 'Add to order' }).click();
  const cart = await openCart(page);
  await cart.getByRole('button', { name: 'Split payment' }).click();
  await cart.getByLabel('Amount A').fill('50');
  await cart.getByLabel('Amount A').blur();
  await page.screenshot({
    path: testInfo.outputPath('split-review-375.png'),
    animations: 'disabled',
  });
  // Two real pointer clicks in quick succession must never duplicate the order.
  await cart.getByRole('button', { name: 'Place Order' }).click({ clickCount: 2 });
  await expect.poll(async () => (await persisted(page)).orders.length).toBe(1);
  const split = (await persisted(page)).orders[0]!;
  expect(split.totalMinor).toBe(14_000);
  expect(split).toMatchObject({ posOrderNumber: 1, displayOrderLabel: 'POS-1' });
  expect(split.items).toHaveLength(1);
  expect(split.items[0]?.modifiers).toMatchObject([
    { modifierId: CHEESE, quantity: 1, unitPriceMinor: 2_000 },
  ]);
  expect(split.payments.map((p) => [p.method.id, p.allocatedMinor])).toEqual([
    [PAYMENT, 5_000],
    [DIGITAL, 9_000],
  ]);
  expect(
    (await persisted(page)).outbox.filter((e) => e.eventType === 'ORDER_PLACED'),
  ).toMatchObject([{ aggregateId: split.id, deliveredAt: null }]);
  await closeCart(page);
  await context.setOffline(false);
  await page.reload();
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  await waitForActiveShell(page);
  expect((await persisted(page)).orders).toEqual([split]);

  await deliveryOrder(page, 'Successful fixture', 2);
  await openBoard(page);
  let card = page.locator('.active-order-card').filter({ hasText: 'Successful fixture' });
  await card.getByRole('button', { name: 'Out for delivery', exact: true }).click();
  await expect(card.getByText('Out for delivery · awaiting settlement')).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath('dispatched-awaiting-375.png'),
    animations: 'disabled',
  });
  let facts = await persisted(page);
  const success = facts.orders.find(
    (o) => o.fulfillment.delivery?.customerName === 'Successful fixture',
  )!;
  expect(success).toMatchObject({
    status: 'ACTIVE',
    totalMinor: 15_500,
    deliveryFeeMinor: 3_500,
    lifecycle: { doneAt: null, dispatchedAt: expect.any(String) },
  });
  await card.getByRole('button', { name: 'Mark Done', exact: true }).click();
  await expect(card).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: 'Orders', exact: true })
    .click();
  await deliveryOrder(page, 'Failed fixture', 3);
  await openBoard(page);
  card = page.locator('.active-order-card').filter({ hasText: 'Failed fixture' });
  await card.getByRole('button', { name: 'Out for delivery', exact: true }).click();
  await card.getByRole('button', { name: 'Delivery Failed', exact: true }).click();
  const failure = page.getByRole('dialog', { name: 'Order POS-3', exact: true });
  await failure.getByLabel('Reason').fill('Courier returned with order');
  await failure.getByRole('button', { name: 'Confirm Delivery Failed' }).click();
  await expect(page.getByRole('tab', { name: /Returned/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('tab', { name: /Active/ }).click();
  await page
    .getByLabel('Active orders')
    .getByRole('button', { name: 'Mark Done', exact: true })
    .click();
  await expect(page.getByText('No active orders', { exact: true })).toBeVisible();
  facts = await persisted(page);
  expect(facts.orders).toHaveLength(3);
  expect(facts.orders.find((o) => o.id === success.id)?.status).toBe('DONE');
  expect(facts.orders.find((o) => o.id === split.id)?.status).toBe('DONE');
  const failed = facts.orders.find(
    (o) => o.fulfillment.delivery?.customerName === 'Failed fixture',
  )!;
  expect(failed.status).toBe('RETURNED');
  expect(facts.expenses.filter((e) => e.kind === 'DELIVERY_FAILED')).toMatchObject([
    { orderId: failed.id, amountMinor: null },
  ]);
  const stock = facts.movements.filter((m) => m.itemId === INGREDIENT);
  expect(stock.reduce((sum, m) => sum + m.quantityDeltaMicros, 0)).toBe(4_625_000);
  expect(stock.reduce((sum, m) => sum + (m.reservedDeltaMicros ?? 0), 0)).toBe(0);
  expect(stock.filter((m) => m.movementType === 'ORDER_CONSUMPTION')).toHaveLength(3);
  expect(new Set(stock.map((m) => m.idempotencyKey)).size).toBe(stock.length);

  await page.getByRole('button', { name: /Demo Worker One/ }).click();
  await page.getByRole('menuitem', { name: 'End Day' }).click();
  const endDay = page.getByRole('dialog', { name: 'End Day' });
  await endDay.getByLabel('Actual Cash').fill('50');
  await endDay.getByRole('button', { name: 'Next' }).click();
  await endDay.getByLabel('Actual Instapay').fill('245');
  await endDay.getByRole('button', { name: 'Reveal Reconciliation' }).click();
  await expect(endDay.getByText('Final Closing Summary')).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('reconciliation-summary-375.png'),
    animations: 'disabled',
  });
  const acceptedEndDayEvents = await installFixtureEndDayReceipts(page);
  await endDay.getByRole('button', { name: 'Close Business Day' }).click();
  await expectFixtureEndDayReceipts(acceptedEndDayEvents);
  await expect(page.getByText('No active Business Day')).toBeVisible();
  facts = await persisted(page);
  expect(facts.days).toMatchObject([{ status: 'CLOSED' }]);
  expect(facts.reconciliations).toHaveLength(1);
  expect(
    facts.reconciliations[0]?.lines.map((l) => [
      l.paymentMethod.id,
      l.expectedMinor,
      l.actualMinor,
      l.differenceMinor,
    ]),
  ).toEqual([
    [PAYMENT, 5_000, 5_000, 0],
    [DIGITAL, 24_500, 24_500, 0],
  ]);
  expect(facts.outbox.filter((e) => e.eventType === 'ORDER_PLACED')).toHaveLength(3);
  expect(new Set(facts.outbox.map((e) => e.idempotencyKey)).size).toBe(facts.outbox.length);
  await page.reload();
  await expect(page.getByText('No active Business Day')).toBeVisible();
  const restored = await persisted(page);
  expect(restored.orders).toEqual(facts.orders);
  expect(restored.movements).toEqual(facts.movements);
  expect(restored.reconciliations).toEqual(facts.reconciliations);
});
