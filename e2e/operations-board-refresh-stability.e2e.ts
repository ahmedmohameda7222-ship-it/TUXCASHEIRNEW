import { expect, test } from '@playwright/test';

const SHOP = '10000000-0000-4000-8000-000000000001';
const DAY = '20000000-0000-4000-8000-000000000001';
const WORKER = '30000000-0000-4000-8000-000000000001';
const ORDER = '40000000-0000-4000-8000-000000000001';

interface RefreshAuditWindow extends Window {
  __refreshAudit: {
    state: { reads: number; mutations: number };
    release: (mode: 'success' | 'error' | 'wrongScope' | 'wrongRow') => void;
    hint: () => void;
  };
}

test('Orders Board does not flash false zero or disappear on re-entry and marks failed revalidation', async ({
  page,
}, info) => {
  await page.addInitScript(
    ({ shop, day, worker, order }) => {
      const now = new Date().toISOString();
      const state = {
        reads: 0,
        pending: [] as Array<(mode: 'success' | 'error' | 'wrongScope' | 'wrongRow') => void>,
        mutations: 0,
      };
      const snapshot = {
        shopId: shop,
        businessDayId: day,
        loadedAt: now,
        cancellationReasonMode: 'LEGACY_FREE_TEXT',
        cancellationReasons: [],
        returnReasonMode: 'LEGACY_FREE_TEXT',
        returnReasons: [],
        orders: [
          {
            id: order,
            shopId: shop,
            businessDayId: day,
            displayOrderNo: 1,
            idempotencyKey: '50000000-0000-4000-8000-000000000001',
            status: 'ACTIVE',
            lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
            source: 'POS',
            operatorWorkerId: worker,
            operatorName: 'Fixture Worker',
            createdAt: now,
            fulfillment: {
              orderTypeId: '60000000-0000-4000-8000-000000000001',
              orderTypeLabel: 'Take Away',
              behavior: 'TAKE_AWAY',
            },
            items: [],
            orderNote: null,
            itemsSubtotalMinor: 12000,
            discountMinor: 0,
            deliveryFeeMinor: 0,
            totalMinor: 12000,
            payments: [],
          },
        ],
      };
      const fail = {
        ok: false,
        error: { code: 'REMOTE_SYNC_ERROR', message: 'Fixture connection unavailable.' },
      };
      const no = () => () => undefined;
      const secondWorker = '30000000-0000-4000-8000-000000000002';
      const activeSession = (id: string, displayName: string) => ({
        ok: true,
        value: {
          status: 'ACTIVE',
          shopId: shop,
          businessDayId: day,
          businessDayStartedAt: now,
          operator: { id, displayName },
        },
      });
      Object.defineProperty(window, '__refreshAudit', {
        value: {
          state,
          release: (mode: 'success' | 'error' | 'wrongScope' | 'wrongRow') =>
            state.pending.shift()?.(mode),
          hint: () =>
            window.dispatchEvent(
              new CustomEvent('tux:canonical-projection-changed', {
                detail: { shopId: shop, kind: 'ORDERS' },
              }),
            ),
        },
      });
      Object.defineProperty(window, 'tuxDesktop', {
        value: {
          session: {
            getState: async () => activeSession(worker, 'Fixture Worker'),
            submitPin: async () => activeSession(secondWorker, 'Second Fixture Worker'),
          },
          orders: { loadWorkspace: async () => fail },
          ordersBoard: {
            loadBoard: async () => {
              state.reads++;
              return new Promise((resolve) =>
                state.pending.push((mode) =>
                  resolve(
                    mode === 'success'
                      ? { ok: true, value: snapshot }
                      : mode === 'wrongScope'
                        ? {
                            ok: true,
                            value: {
                              ...snapshot,
                              businessDayId: '20000000-0000-4000-8000-000000000002',
                              orders: [],
                            },
                          }
                        : mode === 'wrongRow'
                          ? {
                              ok: true,
                              value: {
                                ...snapshot,
                                orders: snapshot.orders.map((order) => ({
                                  ...order,
                                  shopId: '10000000-0000-4000-8000-000000000002',
                                })),
                              },
                            }
                          : fail,
                  ),
                ),
              );
            },
            markDone: async () => {
              state.mutations++;
              return fail;
            },
          },
          workerMenuLayout: {
            load: async () => {
              throw new Error('Fixture unavailable');
            },
            subscribe: no,
          },
          workerUiPreferences: {
            load: async () => {
              throw new Error('Fixture unavailable');
            },
            subscribe: no,
          },
          bulkStock: { loadStockAlerts: async () => fail },
          whatsapp: {
            loadInbox: async () => ({
              ok: true,
              value: {
                conversations: [],
                messages: [],
                quickReplies: [],
                orderLinks: [],
                nextCursor: null,
              },
            }),
            setNotificationViewState: async () => undefined,
          },
          onlineOrders: {
            load: async () => ({ requests: [], syncState: 'SYNCED', errorMessage: null }),
            listRejected: async () => ({ schemaVersion: 1, requests: [] }),
            subscribe: no,
          },
          sync: {
            subscribe: no,
            subscribeCanonicalChange: no,
            getStatus: async () => ({
              state: 'LOCAL_ONLY',
              pendingCount: 0,
              quarantinedCount: 0,
              lastError: null,
              nextRetryAt: null,
              lastSuccessfulDeliveryAt: null,
            }),
          },
        },
      });
    },
    { shop: SHOP, day: DAY, worker: WORKER, order: ORDER },
  );
  const reads = () =>
    page.evaluate(
      () => (window as unknown as RefreshAuditWindow).__refreshAudit.state.reads as number,
    );
  const release = (mode: 'success' | 'error' | 'wrongScope' | 'wrongRow') =>
    page.evaluate(
      (value) => (window as unknown as RefreshAuditWindow).__refreshAudit.release(value),
      mode,
    );
  const hint = () =>
    page.evaluate(() => (window as unknown as RefreshAuditWindow).__refreshAudit.hint());
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  await page.getByRole('button', { name: 'Orders Board', exact: true }).click();
  await expect.poll(reads).toBe(1);
  // Initial unconfirmed local read: neither a fake zero count nor a false empty state.
  await expect(page.getByText('No active orders', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Active 0', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('initial-pending.png') });
  await release('success');
  const card = page.locator('.active-order-card');
  await expect(card).toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'Active 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  await page.getByRole('button', { name: 'Orders Board', exact: true }).click();
  await expect.poll(reads).toBe(2);
  // Same active scope: preserve last confirmed card while explicitly checking it.
  await expect(card).toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'Active 1', exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('reentry-pending.png') });
  const pendingY = (await card.boundingBox())!.y;
  await release('success');
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeEnabled();
  expect(Math.abs((await card.boundingBox())!.y - pendingY)).toBeLessThanOrEqual(2);
  await hint();
  await expect.poll(reads).toBe(3);
  await expect(card).toHaveCount(1);
  await release('error');
  await expect(
    page.getByRole('status').filter({ hasText: 'Showing last saved orders' }),
  ).toBeVisible();
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('refresh-error.png') });
  await hint();
  await expect.poll(reads).toBe(4);
  await expect(card).toHaveCount(1);
  await release('success');
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeEnabled();
  await expect(
    page.getByRole('status').filter({ hasText: 'Showing last saved orders' }),
  ).toHaveCount(0);
  expect(await reads()).toBe(4);
  // A stale event from another day never replaces confirmed current orders.
  await hint();
  await expect.poll(reads).toBe(5);
  await release('wrongScope');
  await expect(
    page.getByRole('status').filter({ hasText: 'Current Business Day changed' }),
  ).toBeVisible();
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeDisabled();
  // Coalesce a burst of hints into one in-flight read plus only one follow-up.
  await hint();
  await expect.poll(reads).toBe(6);
  await hint();
  await hint();
  await hint();
  expect(await reads()).toBe(6);
  await release('success');
  await expect.poll(reads).toBe(7);
  await release('success');
  await expect(card.getByRole('button', { name: 'Mark Done', exact: true })).toBeEnabled();
  // Leave one old worker's request in-flight. The real PIN switch retires its cache.
  await hint();
  await expect.poll(reads).toBe(8);
  await page.locator('.operator-trigger').click();
  await page.getByRole('menuitem', { name: 'Switch / Sign in worker' }).click();
  const switchDialog = page.getByRole('dialog', { name: 'Switch worker' });
  await switchDialog.getByLabel('Enter PIN to Sign In').fill('5678');
  await switchDialog.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.locator('.welcome-action').click();
  await page.getByRole('button', { name: 'Orders Board', exact: true }).click();
  await expect.poll(reads).toBe(9);
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Active 0', exact: true })).toHaveCount(0);
  await release('success'); // old worker's late result
  await expect(card).toHaveCount(0);
  await release('wrongRow'); // new request must also validate the row's shop/day
  await expect(
    page.getByRole('status').filter({ hasText: 'Current orders unavailable' }),
  ).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByText('No active orders', { exact: true })).toHaveCount(0);
  await hint();
  await expect.poll(reads).toBe(10);
  await release('success');
  await expect(card).toHaveCount(1);
  expect(await reads()).toBe(10);
  expect(
    await page.evaluate(
      () => (window as unknown as RefreshAuditWindow).__refreshAudit.state.mutations,
    ),
  ).toBe(0);
});
