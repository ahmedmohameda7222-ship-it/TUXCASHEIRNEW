import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { DirectPurchase, DirectPurchaseLine } from '@tux/admin-contracts';
import {
  SHOP,
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
} from './worker-system-color-test-helpers';
const shop = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const owner = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const business = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const supplier = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const item = '11111111-1111-4111-8111-111111111111';
const productLong = 'Double TUX Extra Cheese Family Burger برجر عائلي جبنة وصوص';
const longSupplier = 'Prime Foods Wholesale – توريدات المواد الغذائية والمستلزمات للمطعم';
const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
function purchase(
  n: number,
  name: string,
  total: number,
  paid: number | null,
  cancelled = false,
): DirectPurchase {
  const line: DirectPurchaseLine = {
    id: id(n + 100),
    inventoryItemId: item,
    itemName: 'Beef',
    unitLabel: 'kg',
    purchaseUnitLabel: 'kg',
    baseMicrosPerPurchaseUnit: 1000000,
    quantityMicros: 1000000,
    baseQuantityMicros: 1000000,
    unitCostMinor: total,
    baseUnitCostMinor: total,
    totalMinor: total,
  };
  return {
    id: id(n),
    shopId: shop,
    supplierId: supplier,
    supplierName: name,
    actorId: owner,
    actorName: n === 4 ? 'Ahmed – أحمد محمد مسؤول المخزون' : 'Ahmed Owner',
    actorKind: 'ADMIN',
    createdAt: `2026-12-${String(26 - n).padStart(2, '0')}T10:00:00Z`,
    reference: `PUR-${100 + n}`,
    note: null,
    status: cancelled ? 'CANCELLED' : 'RECORDED',
    totalMinor: total,
    paidMinor: paid,
    outstandingMinor: paid === null ? null : total - paid,
    cancelledAt: cancelled ? '2026-12-26T10:00:00Z' : null,
    cancelledByName: cancelled ? 'Ahmed Owner' : null,
    cancelReason: cancelled ? 'Fixture cancelled' : null,
    legacy: paid === null,
    paymentKnown: paid !== null,
    lines: [line],
    payments: paid
      ? [
          {
            id: id(n + 200),
            amountMinor: paid,
            paidFrom: 'OTHER',
            actorName: 'Ahmed Owner',
            createdAt: '2026-12-20T10:00:00Z',
          },
        ]
      : [],
  };
}
const purchases = [
  purchase(1, 'Prime Foods', 33000, 10000),
  purchase(2, 'Prime Foods', 30000, 30000),
  purchase(3, 'Prime Foods', 27000, null),
  purchase(4, longSupplier, 123456789, 100000000),
  purchase(5, 'Local market', 50000, 0),
  purchase(6, 'Local market', 12000, 0, true),
];
export async function blockExternal(context: BrowserContext) {
  await context.route('**/*', (r) =>
    new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort(),
  );
}
export async function setupAdmin(page: Page, origin: string) {
  await page.route('**/api/admin/session', (r) =>
    r.fulfill({
      json: {
        principal: {
          employeeId: owner,
          displayName: 'Ahmed Owner',
          businessId: business,
          role: 'OWNER',
          permissions: [
            'purchasing.view',
            'purchasing.manage',
            'purchasing.receive',
            'inventory.view',
            'inventory.adjust',
          ],
          shopIds: [shop],
          shopSummaries: [{ id: shop, name: 'TUX Maadi', active: true, temporaryClosed: false }],
        },
        csrfToken: 'x'.repeat(64),
      },
    }),
  );
  await page.route('**/api/admin/purchasing?**', (r) => {
    const params = new URL(r.request().url()).searchParams;
    const selected = params.get('purchaseId');
    const matches = selected ? purchases.filter((p) => p.id === selected) : purchases;
    return r.fulfill({
      json: {
        shopId: shop,
        suppliers: [
          {
            id: supplier,
            businessId: business,
            name: 'Prime Foods',
            contactName: 'Omar',
            phone: '01000000000',
            email: null,
            active: true,
            version: 1,
          },
        ],
        inventoryItems: [
          {
            id: item,
            name: 'Beef',
            unitLabel: 'kg',
            purchaseUnits: [{ label: 'kg', baseMicrosPerPurchaseUnit: 1000000 }],
          },
        ],
        purchases: matches,
        nextOffset: null,
        truncated: false,
        supplierBalances: [{ supplierId: supplier, outstandingMinor: 23529789 }],
      },
    });
  });
  // Never perform an actual Admin command. Any unexpected endpoint remains isolated.
  await page.route('**/api/admin/purchasing', (r) => r.abort());
  const start = performance.now();
  await page.goto(`${origin}/purchasing`);
  await expect(page.locator('.direct-purchase-row').first()).toBeVisible();
  return Math.round(performance.now() - start);
}
export async function setupOperations(page: Page, origin: string, workerDisplayName?: string) {
  await seedBrowserFallback(page, origin);
  if (workerDisplayName) {
    await page.evaluate(async (displayName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('tux-operations-v2');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('workers', 'readwrite');
          const store = tx.objectStore('workers');
          const request = store.get('20000000-0000-4000-8000-000000000001');
          request.onsuccess = () => store.put({ ...request.result, displayName });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, workerDisplayName);
  }
  const snapshot = minimalConfiguration().snapshot;
  const second = {
    ...snapshot.products[0]!,
    id: '40000000-0000-4000-8000-000000000002',
    name: productLong,
    priceMinor: 1234567,
    sortOrder: 1,
  };
  await page.evaluate(
    async (snapshot) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('tux-operations-v2');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('configurationSnapshots', 'readwrite');
          tx.objectStore('configurationSnapshots').put(snapshot);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    {
      ...snapshot,
      products: [...snapshot.products, second],
      paymentMethods: [
        ...snapshot.paymentMethods,
        {
          id: '80000000-0000-4000-8000-000000000002',
          shopId: SHOP,
          displayName: 'Instapay',
          logicType: 'DIGITAL',
          requiresReconciliation: true,
          sortOrder: 1,
          active: true,
        },
      ],
    },
  );
  const start = performance.now();
  await page.goto(origin);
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
  await expect(page.getByRole('button', { name: 'Add one Single Smashed Patty' })).toBeVisible();
  return Math.round(performance.now() - start);
}
const menuShop = '11111111-1111-4111-8111-111111111111';
const menuCategory = '20000000-0000-4000-8000-000000000001';
const menuProducts = [
  { name: 'Double TUX Burger', priceMinor: 19050 },
  { name: productLong, priceMinor: 1234567 },
  { name: 'Golden Fries', priceMinor: 3000 },
].map((p, i) => ({
  ...p,
  id: `30000000-0000-4000-8000-00000000000${i + 1}`,
  slug: `fixture-product-${i + 1}`,
  categoryId: menuCategory,
  description: 'Fixture product',
  imageUrl: null,
  family: 'TUX',
  bestSeller: i === 0,
  active: true,
  soldOut: false,
  isCombo: false,
  sortOrder: i,
}));
export async function setupMenu(page: Page, origin: string) {
  await page.route('https://catalog.test/functions/v1/catalog-public**', (r) =>
    r.fulfill({
      json: {
        schemaVersion: 2,
        shopId: menuShop,
        revision: 'b'.repeat(64),
        categories: [
          {
            id: menuCategory,
            slug: 'burgers',
            name: 'Burgers',
            description: 'Fixture category',
            active: true,
            sortOrder: 0,
          },
        ],
        products: menuProducts,
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        shop: {
          displayName: 'TUX Test Shop',
          address: 'Road 9, Maadi',
          phone: '+201000000000',
          latitude: 29.9602,
          longitude: 31.2569,
        },
        ordering: {
          available: true,
          temporaryClosed: false,
          onlineOrdersPaused: false,
          minimumOrderMinor: 0,
          fulfillmentPreferences: ['PICKUP'],
          paymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
        },
      },
    }),
  );
  await page.route('https://orders.test/functions/v1/order-intake**', (r) =>
    r.fulfill({ status: 503, json: { error: 'fixture_only' } }),
  );
  const start = performance.now();
  await page.goto(`${origin}/order-now`);
  await expect(page.getByRole('button', { name: 'Add to Cart' }).first()).toBeVisible();
  return Math.round(performance.now() - start);
}
