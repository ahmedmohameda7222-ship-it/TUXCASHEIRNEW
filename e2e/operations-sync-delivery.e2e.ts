import { createHash, pbkdf2Sync } from 'node:crypto';
import type { OpenBusinessDay, OrderSnapshot, WorkerSession } from '@tux/domain';
import { expect, test, type Route } from '@playwright/test';
import { createOrderStore } from '../apps/admin/api/admin/orders';
import type { AdminSupabaseClient } from '../apps/admin/server/supabaseAdmin';
import { buildRemoteMaterializationPlanV1 } from '../packages/sync/src/remoteMaterializer';
import {
  SHOP,
  WORKER,
  minimalConfiguration,
  prepareRenderedOrderControls,
  waitForActiveShell,
} from './worker-system-color-test-helpers';

const REMOTE_ORIGIN = 'https://tux.localhost:4173';
const LOOPBACK_ORIGIN = 'http://127.0.0.1:4173';
const DEVICE_ID = '50000000-0000-4000-8000-000000000001';
const BUSINESS_ID = '60000000-0000-4000-8000-000000000001';

function workerPinHash(pin: string): string {
  const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  const digest = pbkdf2Sync(pin, salt, 210_000, 32, 'sha256');
  return `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`;
}

/** Materialize accepted day/session events: an APPLIED receipt must agree with the canonical read. */
function canonicalFixture() {
  return {
    day: null as OpenBusinessDay | null,
    sessions: new Map<string, WorkerSession>(),
    orders: new Map<string, OrderSnapshot>(),
    accepted: new Set<string>(),
    rejected: new Set<string>(),
    reported: new Set<string>(),
    verifiedReads: [] as Array<{
      dayId: string | null;
      localDayId: string | null;
      openWorkerCount: number;
    }>,
  };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableJson(record[key]))
      .join(',') +
    '}'
  );
}

async function routeRemoteRuntime(
  route: Route,
  capture: {
    orderRow: Readonly<Record<string, unknown>> | null;
    paymentRows: Map<string, Readonly<Record<string, unknown>>>;
    orderPosts: number;
    orderEventIds: string[];
    orderIds: string[];
    auxiliaryUnavailablePaths: string[];
    rejectOrder?: boolean;
    waitToReject?: Promise<void>;
  },
  canonical: ReturnType<typeof canonicalFixture>,
): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());

  if (url.pathname === '/api/operations-shops') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ shops: [{ id: SHOP, name: 'TUX E2E Shop' }] }),
    });
    return;
  }
  if (url.pathname === '/api/device-bootstrap' && request.method() === 'POST') {
    const body = request.postDataJSON() as { pin?: string; shopId?: string };
    expect(body.pin).toBe('1234');
    expect(body.shopId).toBeUndefined();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: SHOP,
        deviceId: DEVICE_ID,
        shop: { id: SHOP, name: 'TUX E2E Shop', active: true },
        worker: {
          id: WORKER,
          shopId: SHOP,
          displayName: 'Demo Worker One',
          pinHash: workerPinHash('1234'),
          active: true,
        },
      }),
    });
    return;
  }
  if (url.pathname === '/api/device-session') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ shopId: SHOP, deviceId: DEVICE_ID }),
    });
    return;
  }
  if (url.pathname === '/api/operations-config') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, bundle: minimalConfiguration() }),
    });
    return;
  }
  if (url.pathname === '/api/worker-auth' && request.method() === 'POST') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        worker: {
          id: WORKER,
          shopId: SHOP,
          displayName: 'Demo Worker One',
          pinHash: workerPinHash('1234'),
          active: true,
        },
      }),
    });
    return;
  }
  if (url.pathname === '/api/operations-inventory') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: SHOP,
        items: [],
        movements: [],
        costs: [],
        nextCursor: null,
        hasMore: false,
      }),
    });
    return;
  }
  if (url.pathname === '/api/operations-order-lifecycle') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ shopId: SHOP, events: [], nextCursor: null, hasMore: false }),
    });
    return;
  }
  if (url.pathname === '/api/online-order-operations') {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 1, requests: [] }),
    });
    return;
  }
  if (url.pathname === '/api/operations-sync' && request.method() === 'GET') {
    const day = canonical.day;
    const localDayId = url.searchParams.get('localDayId');
    const sessions = [...canonical.sessions.values()].map((session) => ({
      ...session,
      deviceId: DEVICE_ID,
    }));
    const openWorkerCount = sessions.filter((session) => session.endedAt === null).length;
    const history = {
      orders: [...canonical.orders.values()],
      sessions,
      expenses: [],
      reconciliation: null,
      workers: day
        ? [{ id: WORKER, shopId: SHOP, displayName: 'Demo Worker One', active: true }]
        : [],
    };
    const snapshot =
      day && url.searchParams.get('snapshot') === '1'
        ? {
            version: 1,
            dayId: day.id,
            revision: String(canonical.accepted.size),
            fingerprint: createHash('sha256')
              .update(JSON.stringify({ day, ...history }))
              .digest('hex'),
            ...history,
          }
        : null;
    canonical.verifiedReads.push({ dayId: day?.id ?? null, localDayId, openWorkerCount });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: SHOP,
        openDayId: day?.id ?? null,
        openingConfigurationAuthority: day === null ? 'NONE' : 'CAPTURED',
        openingConfigurationVersion: day === null ? null : 1,
        openDay: day,
        openWorkerCount,
        localDayStatus: day && localDayId === day.id ? 'OPEN' : null,
        snapshot,
      }),
    });
    return;
  }
  if (url.pathname === '/api/operations-purchases' && request.method() === 'GET') {
    const sessionId = url.searchParams.get('sessionId') ?? '';
    expect(url.searchParams.get('shopId')).toBe(SHOP);
    expect(url.searchParams.get('workerId')).toBe(WORKER);
    expect(canonical.sessions.get(sessionId)?.businessDayId).toBe(canonical.day?.id);
    await route.fulfill({
      json: {
        shopId: SHOP,
        businessDayId: canonical.day?.id,
        suppliers: [],
        inventoryItems: [],
        purchases: [],
        supplierBalances: [],
        truncated: false,
        nextOffset: null,
        purchasePaymentsMinor: 0,
        purchaseCashPaymentsMinor: 0,
      },
    });
    return;
  }
  if (url.pathname === '/api/operations-sync' && request.method() === 'POST') {
    const envelope = request.postDataJSON();
    if (envelope.action === 'REPORT_OFFLINE_CONFLICT_V1') {
      expect(canonical.rejected.has(String(envelope.conflictId))).toBe(true);
      canonical.reported.add(String(envelope.conflictId));
      const events = (envelope.events as Array<{ eventId: string }>).map((event) => {
        buildRemoteMaterializationPlanV1(event);
        return {
          eventId: event.eventId,
          accepted: canonical.accepted.has(event.eventId),
          payloadSha256: createHash('sha256').update(stableJson(event)).digest('hex'),
          canonicalMovementIds: [],
        };
      });
      await route.fulfill({
        json: { ok: true, conflictId: envelope.conflictId, status: 'UNRESOLVED', events },
      });
      return;
    }
    const plan = buildRemoteMaterializationPlanV1(envelope);
    const orderMutation = plan.mutations.find((mutation) => mutation.table === 'orders');
    if (orderMutation !== undefined) {
      capture.orderPosts += 1;
      capture.orderRow = orderMutation.row;
      for (const payment of plan.mutations.filter((mutation) => mutation.table === 'payments')) {
        capture.paymentRows.set(String(payment.row['id']), payment.row);
      }
      capture.orderEventIds.push(String(envelope.eventId));
      capture.orderIds.push(String(orderMutation.row['id']));
      expect(request.headers()['x-tux-event-id']).toBe(envelope.eventId);
      expect(request.headers()['x-tux-idempotency-key']).toBe(envelope.idempotencyKey);
    }
    if (capture.rejectOrder && orderMutation !== undefined) {
      canonical.rejected.add(String(envelope.eventId));
      await capture.waitToReject;
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'stale_operational_revision',
          canonicalStatus: 'CANCELLED',
          canonicalOperationalRevision: 1,
          conflictId: envelope.eventId,
        }),
      });
      return;
    }
    // Only accepted immutable events update the mock server; replay does not duplicate history.
    if (!canonical.accepted.has(String(envelope.eventId))) {
      if (envelope.eventType === 'BUSINESS_DAY_STARTED') {
        expect(canonical.day).toBeNull();
        canonical.day = envelope.payload.businessDay as OpenBusinessDay;
      } else if (envelope.eventType === 'WORKER_SIGNED_IN') {
        const session = envelope.payload.session as WorkerSession;
        expect(session.businessDayId).toBe(canonical.day?.id);
        canonical.sessions.set(session.id, session);
      } else if (orderMutation !== undefined) {
        const order = envelope.payload.order as OrderSnapshot;
        expect(order.businessDayId).toBe(canonical.day?.id);
        canonical.orders.set(order.id, order);
        if (canonical.day)
          canonical.day = {
            ...canonical.day,
            lastAllocatedDisplayOrderNo: Math.max(
              canonical.day.lastAllocatedDisplayOrderNo,
              order.displayOrderNo,
            ),
          };
      }
      canonical.accepted.add(String(envelope.eventId));
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'APPLIED' }),
    });
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    // These auxiliary services are deliberately outside the isolated Order Sync
    // fixture. Record every unavailable endpoint so a new critical dependency
    // cannot silently become an accepted 503 response.
    capture.auxiliaryUnavailablePaths.push(url.pathname);
    await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    return;
  }

  const response = await route.fetch({ url: `${LOOPBACK_ORIGIN}${url.pathname}${url.search}` });
  await route.fulfill({ response });
}

test('Chromium delivers a locally created Order and exposes its canonical Admin row', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  test.skip(
    process.env['TUX_OPERATIONS_BRANCH_E2E'] !== '1',
    'Requires the authenticated Operations build; legacy fallback intentionally disables remote sync.',
  );
  const capture: {
    orderRow: Readonly<Record<string, unknown>> | null;
    paymentRows: Map<string, Readonly<Record<string, unknown>>>;
    orderPosts: number;
    orderEventIds: string[];
    orderIds: string[];
    auxiliaryUnavailablePaths: string[];
  } = {
    orderRow: null,
    paymentRows: new Map(),
    orderPosts: 0,
    orderEventIds: [],
    orderIds: [],
    auxiliaryUnavailablePaths: [],
  };
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  const canonical = canonicalFixture();
  await page.route(`${REMOTE_ORIGIN}/**`, (route) => routeRemoteRuntime(route, capture, canonical));

  await page.goto(REMOTE_ORIGIN);
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  const greeting = page.locator('.welcome-action');
  if (await greeting.isVisible()) await greeting.click();
  await waitForActiveShell(page);
  expect(canonical.verifiedReads[0]).toEqual({
    dayId: null,
    localDayId: null,
    openWorkerCount: 0,
  });
  expect(canonical.verifiedReads).toContainEqual({
    dayId: canonical.day?.id,
    localDayId: canonical.day?.id,
    openWorkerCount: 1,
  });
  expect(canonical.sessions.size).toBe(1);
  await prepareRenderedOrderControls(page);
  await page.getByRole('button', { name: 'Place Order', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  await expect.poll(() => capture.orderPosts, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(page.locator('[data-state="SYNCED"]')).toBeVisible();
  const pendingCount = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('tux-operations-v2');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('outboxEvents', 'readonly');
          const all = transaction.objectStore('outboxEvents').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            resolve(
              (all.result as Array<{ deliveredAt: string | null }>).filter(
                (event) => event.deliveredAt === null,
              ).length,
            );
            database.close();
          };
        };
      }),
  );
  expect(pendingCount).toBe(0);
  // At-least-once delivery may replay the same immutable ORDER_PLACED envelope.
  // It must not manufacture another event or a second canonical Order identity.
  expect(new Set(capture.orderEventIds).size).toBe(1);
  expect(new Set(capture.orderIds).size).toBe(1);

  expect(capture.paymentRows.size).toBe(1);
  expect([...capture.paymentRows.values()]).toEqual([
    expect.objectContaining({
      shop_id: SHOP,
      order_id: capture.orderRow?.['id'],
      payment_method_label_snapshot: 'Cash',
      allocated_minor: capture.orderRow?.['total_minor'],
    }),
  ]);

  const select = async (table: string, query: URLSearchParams) => {
    if (table === 'business_shops') return [{ shop_id: SHOP }];
    if (table === 'orders') {
      // Actual Admin REST aliases extract the immutable receipt identity from the
      // canonical snapshot; this fixture returns those same projected columns.
      const snapshot = capture.orderRow?.['snapshot_json'] as Record<string, unknown>;
      expect(snapshot).toMatchObject({ posOrderNumber: 1, displayOrderLabel: 'POS-1' });
      return [
        {
          ...capture.orderRow,
          pos_order_number: String(snapshot.posOrderNumber),
          snapshot_display_order_label: snapshot.displayOrderLabel,
        },
      ];
    }
    if (table === 'payments') {
      expect(query.get('shop_id')).toBe(`eq.${SHOP}`);
      expect(query.get('order_id')).toBe(`in.(${String(capture.orderRow?.['id'])})`);
      return [...capture.paymentRows.values()];
    }
    throw new Error(`unexpected_table:${table}`);
  };
  const adminOrders = createOrderStore({ select } as unknown as AdminSupabaseClient);
  const result = await adminOrders.searchOrders({
    shopId: SHOP,
    businessId: BUSINESS_ID,
    employeeId: '70000000-0000-4000-8000-000000000001',
    limit: 50,
  });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({
    id: capture.orderRow?.['id'],
    shopId: SHOP,
    status: 'ACTIVE',
    source: 'POS',
    displayOrderLabel: 'POS-1',
    paymentMethodLabels: ['Cash'],
  });
  const allowedUnavailable = new Set([
    '/api/worker-menu-layout',
    '/api/worker-ui-preferences',
    '/api/operations-order-rewards',
    '/api/whatsapp',
    '/api/operations-session-exit',
  ]);
  expect(capture.auxiliaryUnavailablePaths.length).toBeGreaterThan(0);
  expect(capture.auxiliaryUnavailablePaths.filter((path) => !allowedUnavailable.has(path))).toEqual(
    [],
  );
  // Browser console 503s belong exclusively to the deliberately unavailable
  // auxiliary fixture paths above, never the asserted Order Sync endpoint.
  const expectedAuxiliary503 =
    'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
  expect(consoleErrors.filter((message) => message !== expectedAuxiliary503)).toEqual([]);

  await page.screenshot({
    path: testInfo.outputPath('operations-order-delivered-and-synced.png'),
    animations: 'disabled',
    caret: 'hide',
    fullPage: false,
  });
});

test('Operations owner reconciliation warning remains visible without covering cash controls on compact screens', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  test.skip(process.env['TUX_OPERATIONS_BRANCH_E2E'] !== '1');
  let releaseRejection!: () => void;
  const waitToReject = new Promise<void>((resolve) => {
    releaseRejection = resolve;
  });
  const capture = {
    orderRow: null,
    paymentRows: new Map(),
    orderPosts: 0,
    orderEventIds: [],
    orderIds: [],
    auxiliaryUnavailablePaths: [],
    rejectOrder: true,
    waitToReject,
  };
  const canonical = canonicalFixture();
  await page.route(`${REMOTE_ORIGIN}/**`, (route) => routeRemoteRuntime(route, capture, canonical));
  await page.goto(REMOTE_ORIGIN);
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  const greeting = page.locator('.welcome-action');
  if (await greeting.isVisible()) await greeting.click();
  await waitForActiveShell(page);
  expect(canonical.verifiedReads[0]).toEqual({
    dayId: null,
    localDayId: null,
    openWorkerCount: 0,
  });
  expect(canonical.verifiedReads).toContainEqual({
    dayId: canonical.day?.id,
    localDayId: canonical.day?.id,
    openWorkerCount: 1,
  });
  expect(canonical.sessions.size).toBe(1);
  await expect(page.locator('.sync-status--compact-review')).toHaveCount(0);
  await prepareRenderedOrderControls(page);
  await page.getByRole('button', { name: 'Place Order', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => capture.orderPosts, { timeout: 20_000 }).toBeGreaterThan(0);
  // A second cart was already in progress before the first receipt revealed the
  // conflict. Preserve it for layout/safety review; never create a new sale
  // after unresolved canonical recovery has been discovered.
  const secondCart = page.getByRole('button', { name: 'Place Order', exact: true });
  await expect(secondCart).toBeDisabled();
  await prepareRenderedOrderControls(page);
  releaseRejection();
  const warning = page.getByRole('status', { name: /Owner order review required/ });
  await expect(warning).toBeVisible({ timeout: 20_000 });
  await expect(warning).toHaveAttribute('title', /reconcile the conflicting action/);
  await page.screenshot({
    path: testInfo.outputPath('sync-owner-review-1440.png'),
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(warning).toBeVisible();
  const box = await warning.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const controls = page.locator('.orders-workspace');
  await expect(controls).toBeVisible();
  expect((await controls.boundingBox())!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
  const review = page.getByRole('button', { name: /Review & pay/ });
  await expect(review).toBeEnabled();
  const reviewBox = await review.boundingBox();
  expect(reviewBox!.y + reviewBox!.height).toBeLessThanOrEqual(844);
  await page.screenshot({
    path: testInfo.outputPath('sync-owner-review-390.png'),
    animations: 'disabled',
  });
  await review.click();
  const overlay = page.locator('.mobile-cart-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay.getByRole('button', { name: 'Take Away', exact: true })).toBeVisible();
  const cash = overlay.getByRole('button', { name: 'Cash', exact: true });
  await expect(cash).toBeVisible();
  const place = overlay.getByRole('button', { name: 'Place Order', exact: true });
  await expect(place).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('sync-owner-review-cash-controls-390.png'),
    animations: 'disabled',
  });
  await expect(place).toBeEnabled(); // Existing cart remains readable and actionable.
  await place.click(); // The real application authority must reject new activity.
  await expect(overlay.getByText(/Business Day recovery required/)).toBeVisible();
  expect(new Set(capture.orderIds).size).toBe(1);
  await expect.poll(() => canonical.reported.size).toBe(1);
  const localEvidence = await page.evaluate(
    () =>
      new Promise<{
        orderCount: number;
        quarantinedOrderCount: number;
      }>((resolve, reject) => {
        const open = indexedDB.open('tux-operations-v2');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['orders', 'outboxEvents'], 'readonly');
          const orders = tx.objectStore('orders').count();
          const events = tx.objectStore('outboxEvents').getAll();
          tx.oncomplete = () => {
            resolve({
              orderCount: orders.result,
              quarantinedOrderCount: (
                events.result as Array<{
                  eventType: string;
                  quarantinedAt: string | null;
                  deliveredAt: string | null;
                }>
              ).filter(
                (event) =>
                  event.eventType === 'ORDER_PLACED' &&
                  event.quarantinedAt !== null &&
                  event.deliveredAt === null,
              ).length,
            });
            db.close();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  expect(localEvidence).toEqual({ orderCount: 1, quarantinedOrderCount: 1 });
});
