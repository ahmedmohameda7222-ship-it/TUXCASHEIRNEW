import { expect, type Page } from '@playwright/test';
const END_DAY_EVENTS = ['RECONCILIATION_RECORDED', 'BUSINESS_DAY_CLOSED', 'WORKER_SIGNED_OUT'];
/** Only an isolated Playwright mock authority. Exercise the real transport's APPLIED
 * receipt handling instead of directly changing deliveredAt in browser storage. */
export async function installFixtureEndDayReceipts(page: Page): Promise<string[]> {
  const accepted: string[] = [];
  await page.route('**/api/operations-sync', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as { payload?: { eventType?: string } };
    const type = body.payload?.eventType;
    if (type) accepted.push(type);
    await route.fulfill({ json: { status: 'APPLIED' } });
  });
  return accepted;
}
export async function expectFixtureEndDayReceipts(accepted: string[]): Promise<void> {
  await expect
    .poll(() => accepted.filter((event) => END_DAY_EVENTS.includes(event)).slice(-3))
    .toEqual(END_DAY_EVENTS);
}
export async function expectPendingFixtureEndDay(page: Page): Promise<void> {
  const records = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('tux-operations-v2');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<
        Array<{
          eventType: string;
          deliveredAt: string | null;
          appendOrdinal: number;
          businessDayId: string | null;
        }>
      >((resolve, reject) => {
        const req = db.transaction('outboxEvents', 'readonly').objectStore('outboxEvents').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  });
  const endDay = records
    .filter((record) => END_DAY_EVENTS.includes(record.eventType))
    .sort((a, b) => a.appendOrdinal - b.appendOrdinal)
    .slice(-3);
  expect(endDay.map((record) => record.eventType)).toEqual(END_DAY_EVENTS);
  expect(endDay.every((record) => record.deliveredAt === null)).toBe(true);
  expect(new Set(endDay.map((record) => record.businessDayId)).size).toBe(1);
  await expect(page.getByRole('heading', { name: 'End Day saved on this device' })).toBeVisible();
  await expect(page.getByText('No active Business Day')).toHaveCount(0);
}
