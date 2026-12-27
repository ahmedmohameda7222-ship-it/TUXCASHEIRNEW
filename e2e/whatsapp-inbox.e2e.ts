import { pbkdf2Sync } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const SHOP = '10000000-0000-4000-8000-000000000001';
const WORKER = '20000000-0000-4000-8000-000000000001';
const DATABASE = 'tux-operations-v2';
const DRAFT_DATABASE = 'tux-operations-v2-drafts';
const CONVERSATION = 'a0000000-0000-4000-8000-000000000001';
const STOREFRONT_URL = 'https://menu.tux.example';
const STARTER_TEMPLATE_LABEL = 'Order follow-up';

type WhatsAppE2ePolicy = 'FREE_FORM' | 'TEMPLATE_ONLY' | 'BLOCKED';

function pinHash(pin: string): string {
  const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  const digest = pbkdf2Sync(pin, salt, 210_000, 32, 'sha256');
  return `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`;
}

async function seedBrowserFallback(page: Page): Promise<void> {
  await page.route('**/__tux_whatsapp_e2e_seed__', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>seed</title>',
    });
  });
  await page.goto('/__tux_whatsapp_e2e_seed__');
  await page.evaluate(
    async ({ databaseName, draftDatabaseName, shopId, workerId, workerPinHash }) => {
      const deleteDatabase = (name: string) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
          request.onblocked = () => reject(new Error(`Delete blocked for ${name}`));
        });
      await Promise.all([deleteDatabase(databaseName), deleteDatabase(draftDatabaseName)]);

      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          const shops = db.createObjectStore('shops', { keyPath: 'id' });
          shops.createIndex('active', 'active');
          const devices = db.createObjectStore('devices', { keyPath: 'id' });
          devices.createIndex('shopId', 'shopId');
          const workers = db.createObjectStore('workers', { keyPath: 'id' });
          workers.createIndex('shopId', 'shopId');
          db.createObjectStore('workerSessions', { keyPath: 'id' });
          db.createObjectStore('configurationSnapshots', { keyPath: 'shopId' });
          const contacts = db.createObjectStore('customerContacts', { keyPath: 'id' });
          contacts.createIndex('shopPhone', ['shopId', 'normalizedPhone'], { unique: true });
          const days = db.createObjectStore('businessDays', { keyPath: 'id' });
          days.createIndex('shopStatus', ['shopId', 'status']);
          const orders = db.createObjectStore('orders', { keyPath: 'id' });
          orders.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], { unique: true });
          orders.createIndex('businessDayStatus', ['businessDayId', 'status']);
          const expenses = db.createObjectStore('expenses', { keyPath: 'id' });
          expenses.createIndex('businessDayId', 'businessDayId');
          const inventoryItems = db.createObjectStore('inventoryItems', { keyPath: 'id' });
          inventoryItems.createIndex('shopTrackingMode', ['shopId', 'trackingMode']);
          const movements = db.createObjectStore('inventoryMovements', { keyPath: 'id' });
          movements.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], { unique: true });
          const reconciliations = db.createObjectStore('reconciliations', { keyPath: 'id' });
          reconciliations.createIndex('shopBusinessDay', ['shopId', 'businessDayId'], {
            unique: true,
          });
          db.createObjectStore('auditEvents', { keyPath: 'id' });
          const outbox = db.createObjectStore('outboxEvents', { keyPath: 'id' });
          outbox.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], { unique: true });
          outbox.createIndex('deliveredAt', 'deliveredAt');
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      const categoryId = '30000000-0000-4000-8000-000000000001';
      const productId = '40000000-0000-4000-8000-000000000001';
      const orderTypeId = '70000000-0000-4000-8000-000000000001';
      const paymentMethodId = '80000000-0000-4000-8000-000000000001';
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction(
          ['shops', 'workers', 'configurationSnapshots'],
          'readwrite',
        );
        tx.objectStore('shops').put({ id: shopId, name: 'TUX WhatsApp E2E', active: true });
        tx.objectStore('workers').put({
          id: workerId,
          shopId,
          displayName: 'WhatsApp E2E Worker',
          pinHash: workerPinHash,
          active: true,
        });
        tx.objectStore('configurationSnapshots').put({
          shopId,
          version: 1,
          updatedAt: '2026-09-06T00:00:00.000Z',
          categories: [{ id: categoryId, shopId, name: 'Burgers', sortOrder: 0, active: true }],
          products: [
            {
              id: productId,
              shopId,
              categoryId,
              name: 'E2E Burger',
              description: null,
              priceMinor: 10_000,
              imageKey: null,
              active: true,
              soldOut: false,
              family: null,
              isCombo: false,
              sortOrder: 0,
            },
          ],
          modifiers: [],
          productModifierLinks: [],
          comboBeverageOptions: [],
          recipeLines: [],
          orderTypes: [
            {
              id: orderTypeId,
              shopId,
              name: 'Take Away',
              behavior: 'TAKE_AWAY',
              sortOrder: 0,
              active: true,
            },
          ],
          paymentMethods: [
            {
              id: paymentMethodId,
              shopId,
              displayName: 'Cash',
              logicType: 'CASH',
              requiresReconciliation: true,
              sortOrder: 0,
              active: true,
            },
          ],
          deliveryZones: [],
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      database.close();
    },
    {
      databaseName: DATABASE,
      draftDatabaseName: DRAFT_DATABASE,
      shopId: SHOP,
      workerId: WORKER,
      workerPinHash: pinHash('1234'),
    },
  );
  await page.unroute('**/__tux_whatsapp_e2e_seed__');
}

async function configureWhatsAppScenario(
  page: Page,
  policy: WhatsAppE2ePolicy,
  customerName?: string,
): Promise<void> {
  const response = await page.request.post('/__tux_whatsapp_control__', {
    data: { policy, reset: true, customerName },
  });
  expect(response.ok()).toBe(true);
  await expect(response.json()).resolves.toEqual({ ok: true, policy });
}

async function enterActiveShell(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByText('No active Business Day')).toBeVisible();
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  const continueButton = page.locator('.welcome-action');
  if (await continueButton.isVisible().catch(() => false)) await continueButton.click();
  await expect(page.getByRole('navigation', { name: 'Operations' })).toBeVisible({
    timeout: 15_000,
  });
}

async function seedActiveDeliveryOrders(
  page: Page,
  displayOrderNos: readonly number[],
): Promise<readonly string[]> {
  return page.evaluate(
    async ({ databaseName, shopId, workerId, orderNos }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const day = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const tx = database.transaction('businessDays', 'readonly');
        const request = tx.objectStore('businessDays').index('shopStatus').get([shopId, 'OPEN']);
        request.onsuccess = () => {
          if (request.result === undefined) reject(new Error('Open Business Day not found.'));
          else resolve(request.result as Record<string, unknown>);
        };
        request.onerror = () => reject(request.error);
      });
      const businessDayId = String(day['id']);
      const ids = orderNos.map(
        (orderNo) => `d0000000-0000-4000-8000-${String(orderNo).padStart(12, '0')}`,
      );
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction(['businessDays', 'orders'], 'readwrite');
        const orders = tx.objectStore('orders');
        for (const [index, orderNo] of orderNos.entries()) {
          orders.put({
            id: ids[index],
            shopId,
            businessDayId,
            displayOrderNo: orderNo,
            idempotencyKey: `whatsapp-e2e-order-${orderNo}`,
            status: 'ACTIVE',
            source: 'POS',
            operatorWorkerId: workerId,
            operatorName: 'WhatsApp E2E Worker',
            createdAt: `2026-09-06T00:${String(index + 1).padStart(2, '0')}:00.000Z`,
            fulfillment: {
              orderTypeId: '70000000-0000-4000-8000-000000000003',
              orderTypeLabel: 'Delivery',
              behavior: 'DELIVERY',
              delivery: {
                customerContactId: null,
                customerName: 'E2E Customer',
                normalizedPhone: '+201001234567',
                address: 'E2E Address',
                zoneId: '90000000-0000-4000-8000-000000000001',
                zoneLabel: 'E2E Zone',
                configuredFeeMinor: 0,
                finalFeeMinor: 0,
              },
            },
            items: [
              {
                id: `e0000000-0000-4000-8000-${String(orderNo).padStart(12, '0')}`,
                productId: '40000000-0000-4000-8000-000000000001',
                productName: 'E2E Burger',
                unitPriceMinor: 10_000,
                quantity: 1,
                modifiers: [],
                comboBeverages: [],
                itemNote: null,
              },
            ],
            orderNote: null,
            itemsSubtotalMinor: 10_000,
            discountMinor: 0,
            deliveryFeeMinor: 0,
            totalMinor: 10_000,
            payments: [
              {
                id: `f0000000-0000-4000-8000-${String(orderNo).padStart(12, '0')}`,
                method: {
                  id: '80000000-0000-4000-8000-000000000001',
                  label: 'Cash',
                  logicType: 'CASH',
                },
                allocatedMinor: 10_000,
                receivedMinor: 10_000,
                changeMinor: 0,
              },
            ],
          });
        }
        const highest = Math.max(Number(day['lastAllocatedDisplayOrderNo'] ?? 0), ...orderNos);
        tx.objectStore('businessDays').put({ ...day, lastAllocatedDisplayOrderNo: highest });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      database.close();
      return ids;
    },
    {
      databaseName: DATABASE,
      shopId: SHOP,
      workerId: WORKER,
      orderNos: [...displayOrderNos],
    },
  );
}

async function openWhatsAppConversation(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: /^WhatsApp\b/ })
    .click();
  const conversation = page.locator(`[data-conversation-id="${CONVERSATION}"]`);
  await expect(conversation).toContainText('E2E Customer');
  if (
    !(await page.getByLabel('Active WhatsApp conversation').isVisible()) ||
    (await conversation.getAttribute('aria-current')) !== 'true'
  ) {
    await conversation.click();
  }
  await expect(conversation).toHaveAttribute('aria-current', 'true');
  await expect(page.getByLabel('Message history')).toContainText('Can I order?');
}

test('inbound unread opens and explicit reply sends exactly once', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);

  const inboxResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/whatsapp',
  );
  await enterActiveShell(page);

  const inboxResponse = await inboxResponsePromise;
  expect(inboxResponse.status()).toBe(200);
  expect(inboxResponse.headers()['content-type']).toContain('application/json');
  await expect(inboxResponse.json()).resolves.toMatchObject({
    conversations: [
      {
        id: CONVERSATION,
        customerName: 'E2E Customer',
        unreadCount: 1,
      },
    ],
  });

  await openWhatsAppConversation(page);
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Yes — what would you like?');
  const sendResponsePromise = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    if (new URL(response.url()).pathname !== '/api/whatsapp') return false;
    return response.request().postData()?.includes('SEND_MESSAGE') === true;
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const sendResponse = await sendResponsePromise;
  expect(sendResponse.status()).toBe(200);
  expect(sendResponse.request().postDataJSON()).toMatchObject({
    action: 'SEND_MESSAGE',
    workerId: WORKER,
    conversationId: CONVERSATION,
  });
  await expect(sendResponse.json()).resolves.toMatchObject({
    message: { sentByWorkerId: WORKER },
  });
  await expect(page.getByLabel('Message history')).toContainText('Yes — what would you like?');

  const counters = await page.request.get('/__tux_whatsapp_assertions__');
  expect(counters.ok()).toBe(true);
  await expect(counters.json()).resolves.toMatchObject({ sendMessage: 1 });
});

test('one active delivery order is shown directly', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await seedActiveDeliveryOrders(page, [41]);
  await openWhatsAppConversation(page);

  const context = page.getByLabel('Customer and order context');
  await expect(context).toContainText('Order #41');
  await expect(context).toContainText('Delivery');
  await expect(context).toContainText('Not linked');
  await expect(context.getByText('Choose an order explicitly')).toHaveCount(0);
});

test('multiple active orders require explicit link selection', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  const [, selectedOrderId] = await seedActiveDeliveryOrders(page, [41, 42]);
  await openWhatsAppConversation(page);

  const context = page.getByLabel('Customer and order context');
  await expect(context.getByText('Choose an order explicitly')).toBeVisible();
  await expect(context.getByText('Order #41')).toBeVisible();
  await expect(context.getByText('Order #42')).toBeVisible();

  const selectedOrder = context.getByText('Order #42').locator('..').locator('..');
  const linkResponsePromise = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    if (new URL(response.url()).pathname !== '/api/whatsapp') return false;
    return response.request().postData()?.includes('LINK_ORDER') === true;
  });
  await selectedOrder.getByRole('button', { name: 'Link', exact: true }).click();
  const linkResponse = await linkResponsePromise;
  expect(linkResponse.status()).toBe(200);
  expect(linkResponse.request().postDataJSON()).toMatchObject({
    action: 'LINK_ORDER',
    workerId: WORKER,
    conversationId: CONVERSATION,
    orderId: selectedOrderId,
    linked: true,
  });
});

test('Create Order from Chat starts empty customer-prefilled draft', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await openWhatsAppConversation(page);

  await page.getByRole('button', { name: 'Create Order from Chat', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Current order' })).toContainText(
    'Your order is empty.',
  );

  const drafts = await page.evaluate(async (databaseName) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const tx = database.transaction('drafts', 'readonly');
      const request = tx.objectStore('drafts').getAll();
      request.onsuccess = () => resolve(request.result as Record<string, unknown>[]);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return rows;
  }, DRAFT_DATABASE);

  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    lines: [],
    delivery: {
      normalizedPhone: '01001234567',
      displayPhone: '01001234567',
      customerName: 'E2E Customer',
    },
  });
});

test('FREE_FORM Send Menu inserts canonical URL without auto-send', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await openWhatsAppConversation(page);

  await page.getByRole('button', { name: 'Send Menu', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    `منيو TUX 👇\n${STOREFRONT_URL}`,
  );

  const counters = await page.request.get('/__tux_whatsapp_assertions__');
  await expect(counters.json()).resolves.toMatchObject({ sendMessage: 0, sendTemplate: 0 });
});

test('TEMPLATE_ONLY preserves chat and blocks paid templates in the manual inbox', async ({
  page,
}) => {
  await configureWhatsAppScenario(page, 'TEMPLATE_ONLY');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await openWhatsAppConversation(page);
  await expect(page.getByText('The 24-hour reply window is closed.')).toBeVisible();
  await expect(page.getByRole('button', { name: STARTER_TEMPLATE_LABEL })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  const counters = await page.request.get('/__tux_whatsapp_assertions__');
  await expect(counters.json()).resolves.toMatchObject({ sendTemplate: 0 });
});

test('BLOCKED preserves history without outbound actions', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await configureWhatsAppScenario(page, 'BLOCKED');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await openWhatsAppConversation(page);

  const composer = page.locator('[data-whatsapp-policy="BLOCKED"]');
  await expect(composer).toBeVisible();
  await expect(composer.getByText('The 24-hour reply window is closed.')).toBeVisible();
  await expect(page.getByLabel('Message history')).toContainText('Can I order?');
  await expect(page.locator('[data-whatsapp-send-menu]')).toHaveCount(0);
  await expect(page.locator('[data-whatsapp-send]')).toHaveCount(0);
  await expect(page.locator('[data-template-id]')).toHaveCount(0);
});

// The manual inbox is a list/detail workflow, not a scaled-down desktop stack.
test('manual inbox adapts to one pane on compact screens and keeps chat and composer visible', async ({
  page,
}, testInfo) => {
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: /^WhatsApp\b/ })
    .click();
  const rail = page.locator('[data-whatsapp-pane="rail"]');
  const detail = page.getByLabel('Active WhatsApp conversation');
  const row = page.locator(`[data-conversation-id="${CONVERSATION}"]`);
  await expect(row).toBeVisible();
  await expect(
    (await page.request.get('/__tux_whatsapp_assertions__')).json(),
  ).resolves.toMatchObject({ markRead: 0 });
  const compact = (page.viewportSize()?.width ?? 1440) <= 768;
  if (compact) {
    await expect(detail).not.toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('manual-list.png') });
  }
  await row.click();
  await expect(detail).toBeVisible();
  if (compact) await expect(rail).not.toBeVisible();
  else await expect(rail).toBeVisible();
  const history = page.getByLabel('Message history');
  const composer = page.locator('[data-whatsapp-region="composer"]');
  await expect(history.getByText('Can I order?')).toBeInViewport();
  await expect
    .poll(
      async () => (await (await page.request.get('/__tux_whatsapp_assertions__')).json()).markRead,
    )
    .toBe(1);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  const [historyBox, composerBox] = await Promise.all([
    history.boundingBox(),
    composer.boundingBox(),
  ]);
  expect(historyBox!.height).toBeGreaterThan(80);
  expect(historyBox!.y + historyBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('manual-inbox.png') });
  const attachment = page.getByLabel('Attachments and location');
  await expect(page.getByRole('button', { name: 'Current Location' })).not.toBeVisible();
  await attachment.click();
  await expect(page.getByRole('button', { name: 'Current Location' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('manual-attachment-menu.png') });
  await attachment.press('Escape');
  await expect(page.getByRole('button', { name: 'Current Location' })).not.toBeVisible();
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Hello from the manual inbox');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(history).toContainText('Hello from the manual inbox');
  await page.screenshot({ path: testInfo.outputPath('manual-reply-sent.png') });
  if (compact) {
    await page.getByRole('button', { name: 'Back to conversations' }).click();
    await expect(rail).toBeVisible();
    await expect(detail).not.toBeVisible();
    await expect(row).toBeFocused();
  }
});

test('manual inbox remains legible in dark mode at phone width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-browser-fallback');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  await enterActiveShell(page);
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: /^WhatsApp\b/ })
    .click();
  await expect(page.getByRole('heading', { name: 'WhatsApp' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('manual-list-dark.png') });
  await page.locator(`[data-conversation-id="${CONVERSATION}"]`).click();
  await expect(page.getByLabel('Message history').getByText('Can I order?')).toBeInViewport();
  await expect(page.getByLabel('Message', { exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Back to conversations' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('manual-inbox-dark.png') });
});

// Overlay-mode keyboard simulation: the CSS layout viewport remains 844px while
// visualViewport shrinks. No actual OS keyboard is claimed by this browser test.
test('refinement: keeps focused composer and Send above overlay keyboard', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    let height = innerHeight;
    let offsetTop = 0;
    Object.defineProperties(viewport, {
      width: { get: () => innerWidth },
      height: { get: () => height },
      offsetTop: { get: () => offsetTop },
      offsetLeft: { get: () => 0 },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    Object.defineProperty(window, '__testWhatsAppViewport', {
      value: (next: number, top = 0) => {
        height = next;
        offsetTop = top;
        viewport.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('scroll'));
      },
    });
  });
  await configureWhatsAppScenario(page, 'FREE_FORM');
  await seedBrowserFallback(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/whatsapp', async (route) => {
    if (
      route.request().method() === 'POST' &&
      route.request().postDataJSON().action === 'RESOLVE_TARGET'
    )
      await gate;
    await route.continue();
  });
  await enterActiveShell(page);
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: /^WhatsApp\b/ })
    .click();
  await page.locator(`[data-conversation-id="${CONVERSATION}"]`).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(message).toBeDisabled();
  await expect(message).toHaveAttribute('placeholder', 'Loading draft…');
  release();
  await expect(message).toBeEnabled();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await message.fill('Draft remains above keyboard');
  await page.screenshot({ path: info.outputPath('ops-wa-before-keyboard.png') });
  await page.evaluate(() =>
    (
      window as unknown as { __testWhatsAppViewport: (height: number, top: number) => void }
    ).__testWhatsAppViewport(420, 20),
  );
  await page.screenshot({ path: info.outputPath('ops-wa-keyboard-overlay.png') });
  await expect
    .poll(async () => (await send.boundingBox())!.y + (await send.boundingBox())!.height)
    .toBeLessThanOrEqual(441);
  await expect
    .poll(async () => (await message.boundingBox())!.y + (await message.boundingBox())!.height)
    .toBeLessThanOrEqual(441);
  await expect(message).toHaveValue('Draft remains above keyboard');
  await expect(message).toBeFocused();
  expect(
    await send.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }),
  ).toBe(true);
  await page.evaluate(() =>
    (
      window as unknown as { __testWhatsAppViewport: (height: number, top: number) => void }
    ).__testWhatsAppViewport(844, 0),
  );
  await expect(message).toHaveValue('Draft remains above keyboard');
  await page.evaluate(() =>
    (
      window as unknown as { __testWhatsAppViewport: (height: number, top: number) => void }
    ).__testWhatsAppViewport(420, 20),
  );
  await expect
    .poll(async () => (await send.boundingBox())!.y + (await send.boundingBox())!.height)
    .toBeLessThanOrEqual(441);
  await send.click();
  await expect(page.getByLabel('Message history')).toContainText('Draft remains above keyboard');
});

const refineWidths = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440];
const longCustomer =
  'Alexandria Customer with a very long family name أحمد محمد عبد الرحمن عائلة طويلة';
for (const theme of ['light', 'dark'] as const)
  for (const width of refineWidths) {
    test(`refinement matrix ${theme} ${width}px cashier inbox and detail`, async ({
      page,
    }, info) => {
      const height = width === 320 ? 640 : width < 600 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await configureWhatsAppScenario(page, 'FREE_FORM', longCustomer);
      await seedBrowserFallback(page);
      await enterActiveShell(page);
      await page
        .getByRole('navigation', { name: 'Operations' })
        .getByRole('button', { name: /^WhatsApp\b/ })
        .click();
      const row = page.locator(`[data-conversation-id="${CONVERSATION}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText(longCustomer);
      await page.screenshot({ path: info.outputPath(`ops-wa-${theme}-${width}-list.png`) });
      await row.click();
      const message = page.getByRole('textbox', { name: 'Message', exact: true });
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await expect(message).toBeInViewport();
      await expect(send).toBeInViewport();
      await expect(page.getByLabel('Message history').getByText('Can I order?')).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Create Order from Chat' })).toBeVisible();
      const header = page.locator('[data-whatsapp-region="conversation-header"]');
      const headerGeometry = await header.evaluate((el) => {
        const title = el.querySelector('h2')!.getBoundingClientRect();
        const menu = el.querySelector('summary')!.getBoundingClientRect();
        return {
          overlap: title.right > menu.left,
          fullName: el.querySelector('h2')!.getAttribute('title'),
        };
      });
      expect(headerGeometry.overlap).toBe(false);
      expect(headerGeometry.fullName).toBe(longCustomer);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const box = await send.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`ops-wa-${theme}-${width}-detail.png`) });
    });
  }
for (const [label, width, height, font] of [
  ['root-text', 390, 844, 32],
  ['landscape', 844, 390, 16],
  ['zoom-proxy', 720, 480, 16],
] as const) {
  test(`refinement stress ${label}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await configureWhatsAppScenario(page, 'FREE_FORM', longCustomer);
    await seedBrowserFallback(page);
    await enterActiveShell(page);
    await page
      .getByRole('navigation', { name: 'Operations' })
      .getByRole('button', { name: /^WhatsApp\b/ })
      .click();
    await page.evaluate((size) => (document.documentElement.style.fontSize = size + 'px'), font);
    const row = page.locator(`[data-conversation-id="${CONVERSATION}"]`);
    await expect(row).toBeVisible();
    await row.click();
    const message = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(message).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath(`ops-wa-${label}-detail.png`) });
  });
}
