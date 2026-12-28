import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
test('actual Operations stage renders canonical phone/desktop pickup and close; after cutoff only close', async ({
  page,
}, info) => {
  const shop = randomUUID(),
    day = randomUUID(),
    workerSessionId = randomUUID(),
    order = randomUUID(),
    method = randomUUID(),
    rec = randomUUID();
  let device = '',
    seal: string | null = null,
    ready = false,
    done = false,
    overdue = false,
    closeState = 'CLOSE_PREPARING',
    lastCommand = '',
    firstFinish: unknown = null;
  await page.route('**/api/device-bootstrap', async (route) => {
    const b = route.request().postDataJSON();
    expect(b.pin).toBe('1234');
    device = b.deviceId;
    await route.fulfill({ json: { shopId: shop, deviceId: device } });
  });
  await page.route('**/api/operations-multidevice-secondary', async (route) => {
    const b = route.request().postDataJSON();
    expect(route.request().headers()['authorization']).toBeUndefined();
    if (b.action === 'DISCOVER_MANAGED_DAY')
      return route.fulfill({
        json: {
          shopId: shop,
          deviceId: device,
          businessDayId: day,
          epoch: 1,
          writerRole: 'SECONDARY',
          startedAt: '2026-12-27T13:00:00Z',
          requiresPreviousDayClose: overdue,
          sealId: seal,
        },
      });
    expect(b.dayId).toBe(day);
    expect(b.workerId).toBeUndefined();
    expect(b.proof).toMatch(/^[a-f0-9]{64}$/);
    if (b.action === 'LOGIN_READY')
      return route.fulfill({
        json: { presenceId: b.presenceId, workerSessionId, expiresAt: '2026-12-28T15:00:00Z' },
      });
    if (b.action === 'READ_MANAGED_PICKUPS')
      return route.fulfill({
        json: {
          businessDayId: day,
          configurationVersion: 1,
          activeOrderCount: done ? 0 : 1,
          orders: done
            ? []
            : [
                {
                  id: order,
                  revision: ready ? 1 : 0,
                  totalMinor: 1000,
                  onlineOrderNumber: 'ON-1',
                  readyForPickup: ready,
                  eligible: ready,
                },
              ],
          nextCursor: null,
        },
      });
    if (b.action === 'SUBMIT_READY' || b.action === 'SUBMIT_DONE') {
      expect(b.orderId).toBe(order);
      lastCommand = b.commandId;
      if (b.action === 'SUBMIT_READY') ready = true;
      else done = true;
      return route.fulfill({ json: { commandId: lastCommand, state: 'QUEUED', reason: null } });
    }
    if (b.action === 'STATUS_READY')
      return route.fulfill({
        json: { commandId: lastCommand, state: 'ACKNOWLEDGED', reason: null },
      });
    if (b.action === 'CLOSE_PREPARE') seal = b.sealId;
    if (b.action === 'CLOSE_PREPARE' || b.action === 'CLOSE_STATUS')
      return route.fulfill({
        json: {
          businessDayId: day,
          epoch: 1,
          sealId: seal,
          state: closeState,
          activeOrderCount: done ? 0 : 1,
          pendingCommandCount: 0,
          registeredDraftCount: 0,
          conflictCount: 0,
          requiresPreviousDayClose: overdue,
          primaryProofReceived: closeState === 'JOURNAL_VERIFIED',
        },
      });
    if (b.action === 'CLOSE_PREVIEW')
      return route.fulfill({
        json: {
          businessDayId: day,
          epoch: 1,
          sealId: seal,
          state: 'JOURNAL_VERIFIED',
          fingerprint: 'a'.repeat(64),
          methods: [
            { paymentMethodId: method, label: 'Cash', logicType: 'CASH', expectedMinor: 1000 },
          ],
        },
      });
    if (b.action === 'CLOSE_FINALIZE') {
      if (firstFinish === null) {
        firstFinish = b;
        return route.abort('failed');
      }
      expect(b).toEqual(firstFinish);
      return route.fulfill({
        json: {
          state: 'CLOSED',
          businessDayId: day,
          sealId: seal,
          reconciliationId: rec,
          endedAt: '2026-12-28T15:00:00Z',
        },
      });
    }
    throw Error('Unexpected request ' + b.action);
  });
  await page.goto('/');
  await page.getByLabel('Worker PIN').fill('1234');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Continue existing day' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  await expect(page.getByRole('heading', { name: 'ON-1' })).toBeVisible();
  await page.getByRole('button', { name: 'Ready for pickup' }).click();
  await page.getByRole('button', { name: 'Check action status' }).click();
  await page.getByRole('button', { name: 'Mark done' }).click();
  await page.getByRole('button', { name: 'Check action status' }).click();
  await expect(page.getByRole('heading', { name: 'ON-1' })).toHaveCount(0);
  await page.getByRole('button', { name: 'End Day' }).click();
  await expect(page.getByText('Waiting for the primary laptop', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check sync status' })).toBeEnabled();
  await expect(page.getByText('Confirmed by primary laptop')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('waiting-close.png'), fullPage: true });
  closeState = 'JOURNAL_VERIFIED';
  await page.getByRole('button', { name: 'Check sync status' }).click();
  await page.getByLabel('Cash actual count', { exact: false }).fill('10');
  await page.getByRole('button', { name: 'Confirm End Day' }).click();
  await expect(page.getByRole('button', { name: 'Retry exact reconciliation' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry exact reconciliation' }).click();
  await expect(page.getByRole('heading', { name: 'Business Day closed' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('closed.png'), fullPage: true });
  // Fresh login after Cairo cutoff never offers Continue existing.
  overdue = true;
  seal = null;
  done = false;
  ready = false;
  await page.reload();
  await page.getByLabel('Worker PIN').fill('1234');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    page.getByRole('button', { name: 'End previous day & start new day' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue existing day' })).toHaveCount(0);
});
