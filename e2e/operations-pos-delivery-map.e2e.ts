import { toOperationsSyncEnvelopeV1, type OutboxEvent } from '@tux/domain';
import { buildRemoteMaterializationPlanV1 } from '../packages/sync/src/remoteMaterializer';
import { expect, test } from '@playwright/test';
import {
  DATABASE,
  SHOP,
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
} from './worker-system-color-test-helpers';
const delivery = '70000000-0000-4000-8000-000000000002',
  zone = '90000000-0000-4000-8000-000000000001',
  custom = '90000000-0000-4000-8000-000000000002';
const tile = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRikAAAAASUVORK5CYII=',
  'base64',
);

test('phone delivery map resolves the published zone, outside exception, manual fallback and durable order', async ({
  page,
}, testInfo) => {
  await page.route(/https:\/\/maps\.geoapify\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: tile }),
  );
  let failReverseOnce = true;
  await page.route(/https:\/\/api\.geoapify\.com\//, (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('text') ?? '';
    if (url.pathname.endsWith('/reverse')) {
      expect(url.searchParams.get('type')).toBe('street');
      expect(url.searchParams.get('limit')).toBe('5');
      expect(url.searchParams.get('lang')).toBe('ar');
      expect(url.searchParams.has('text')).toBe(false);
    } else expect(url.searchParams.get('filter')).toBe('countrycode:eg');
    if (url.pathname.endsWith('/reverse') && failReverseOnce) {
      failReverseOnce = false;
      return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.pathname.endsWith('/reverse'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        json: {
          features: [
            {
              properties: {
                formatted: '0 بيتشو سيتي، حلوان، 4236044، مصر',
                country_code: 'eg',
                result_type: 'building',
                distance: 285,
              },
            },
            {
              properties: {
                formatted: 'شارع كورنيش النيل، القاهرة، مصر',
                street: 'شارع كورنيش النيل',
                state: 'القاهرة',
                country: 'مصر',
                country_code: 'eg',
                result_type: 'street',
                distance: 14.4,
                rank: { confidence_street_level: 0.9 },
              },
            },
          ],
        },
      });
    const broad = query === 'كورنيش النيل المعادي';
    const weakStreet = query === 'شارع السعادة زهراء المعادي';
    const exactStreet = query === 'شارع السعادة';
    const inside = query.includes('Inside') || broad || exactStreet;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      json: {
        features:
          query.includes('Missing') || (query.includes('كورنيش') && !broad)
            ? []
            : [
                {
                  properties: {
                    formatted: broad
                      ? 'Corniche nearby candidate'
                      : weakStreet
                        ? 'شارع زهراء المعادي, مصر'
                        : exactStreet
                          ? 'شارع السعادة, حلوان, مصر'
                          : inside
                            ? 'Inside street'
                            : 'Outside street',
                    lat: inside ? 29.98 : 30.02,
                    lon: 31.33,
                  },
                },
              ],
      },
    });
  });
  await seedBrowserFallback(page);
  const snapshot = minimalConfiguration().snapshot;
  await page.evaluate(
    async ({ dbName, snapshot }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(dbName);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('configurationSnapshots', 'readwrite');
        tx.objectStore('configurationSnapshots').put(snapshot);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    {
      dbName: DATABASE,
      snapshot: {
        ...snapshot,
        orderTypes: [
          ...snapshot.orderTypes,
          {
            id: delivery,
            shopId: SHOP,
            name: 'Delivery',
            behavior: 'DELIVERY',
            active: true,
            sortOrder: 1,
          },
        ],
        deliveryZones: [
          {
            id: zone,
            shopId: SHOP,
            name: 'Maadi',
            feeMinor: 3000,
            active: true,
            sortOrder: 0,
            boundary: {
              kind: 'POLYGON',
              points: [
                { latitude: 29.97, longitude: 31.32 },
                { latitude: 29.97, longitude: 31.34 },
                { latitude: 29.99, longitude: 31.34 },
                { latitude: 29.99, longitude: 31.32 },
              ],
            },
          },
          {
            id: custom,
            shopId: SHOP,
            name: 'Custom Zone',
            feeMinor: 8000,
            active: true,
            sortOrder: 1,
            boundary: null,
            customFeeAllowed: true,
          },
        ],
      },
    },
  );
  await page.goto('/');
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(() =>
    document.querySelector('.welcome-action,[aria-label="Operations"]'),
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);
  await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  const review = page.getByRole('button', { name: /Review & pay/i });
  if (await review.isVisible()) await review.click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  await cart.getByRole('button', { name: 'Delivery', exact: true }).click();
  await cart.getByLabel('Contact number').fill('01012345678');
  await cart.getByLabel('Contact number').blur();
  await cart.getByLabel('Customer name').fill('QA Telephone');
  await cart.getByLabel('Customer name').blur();
  await cart.getByRole('button', { name: 'Find address on map' }).click();
  const map = page.getByRole('dialog', { name: 'Delivery location' });
  await expect(map).toBeVisible();
  await map.getByRole('region', { name: 'Interactive delivery zone map' }).click();
  await expect(map.getByText(/No reliable nearby street was found/)).toBeVisible();
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await map.getByRole('button', { name: 'Retry address lookup' }).click();
  await expect(map.getByText('Nearest mapped street (approximate)', { exact: true })).toBeVisible();
  await expect(map.getByText('About 14 m from the pin.', { exact: true })).toBeVisible();
  await expect(map.getByLabel('Full delivery address (confirm with customer)')).toHaveValue(
    'شارع كورنيش النيل, القاهرة, مصر',
  );
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await map.getByLabel('Search address').fill('شارع السعادة زهراء المعادي');
  await map.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    map.getByRole('button', { name: 'شارع السعادة, حلوان, مصر', exact: true }),
  ).toBeVisible();
  await map.getByRole('region', { name: 'Interactive delivery zone map' }).press('ArrowRight');
  await expect(map.getByText('Nearest mapped street (approximate)', { exact: true })).toBeVisible();
  await expect(map.getByLabel('Full delivery address (confirm with customer)')).toHaveValue(
    'شارع السعادة زهراء المعادي',
  );
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await map.getByRole('button', { name: 'Close', exact: true }).click();
  await cart.getByLabel('Full address').fill('Inside street');
  await cart.getByLabel('Full address').blur();
  await cart.getByRole('button', { name: 'Find address on map' }).click();
  await expect(map).toBeVisible();
  await map.getByLabel('Search address').fill('Missing street');
  await map.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(map.getByRole('status').filter({ hasText: 'No matching address' })).toBeVisible();
  await map.getByLabel('Search address').fill('٢٧ عمرات النور كورنيش النيل المعادي');
  await map.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    map.getByText('Nearby matches found. Check the exact location with the customer.'),
  ).toBeVisible();
  await map.getByRole('button', { name: 'Corniche nearby candidate', exact: true }).click();
  await expect(map.getByText('Nearest mapped street (approximate)', { exact: true })).toBeVisible();
  await expect(map.getByLabel('Full delivery address (confirm with customer)')).toHaveValue(
    'Inside street',
  );
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await map.getByRole('button', { name: 'Choose zone manually' }).click();
  await cart.getByRole('combobox', { name: 'Zone', exact: true }).selectOption(zone);
  await cart.getByRole('button', { name: 'Find address on map' }).click();
  await map.getByRole('button', { name: 'Search', exact: true }).click();
  await map.getByRole('button', { name: 'Inside street', exact: true }).click();
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeEnabled();
  await expect(map.getByRole('status')).toContainText('Maadi');
  const confirmedAddress = map.getByLabel('Full delivery address (confirm with customer)');
  await expect(confirmedAddress).toHaveValue('Inside street');
  await confirmedAddress.fill('Inside street, building 5');
  const viewport = map.getByRole('region', { name: 'Interactive delivery zone map' });
  await viewport.press('ArrowRight');
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeDisabled();
  await expect(confirmedAddress).toHaveValue('Inside street, building 5');
  const ack = map.getByRole('checkbox', {
    name: 'I confirmed this address matches the pin with the customer.',
  });
  await ack.check();
  await expect(map.getByRole('button', { name: 'Confirm location' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('delivery-map-inside.png') });
  await map.getByRole('button', { name: 'Confirm location' }).click();
  await expect(cart.getByRole('combobox', { name: 'Zone', exact: true })).toHaveValue(zone);
  await expect(cart.getByText('Location confirmed', { exact: false })).toBeVisible();
  await expect(cart.getByLabel('Full address')).toHaveValue('Inside street, building 5');
  // An owner can publish a fee revision while the cashier is preparing this order.
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await page.evaluate(
    async ({ dbName, zone }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(dbName);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('configurationSnapshots', 'readwrite');
          const store = tx.objectStore('configurationSnapshots');
          const r = store.getAll();
          r.onsuccess = () => {
            const latest = r.result.sort((a, b) => b.version - a.version)[0];
            store.put({
              ...latest,
              version: latest.version + 1,
              deliveryZones: latest.deliveryZones.map((z: { id: string }) =>
                z.id === zone ? { ...z, feeMinor: 4000 } : z,
              ),
            });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DATABASE, zone },
  );
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/menu or checkout settings changed/i)).toBeVisible();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(cart.getByText(/delivery zone fee changed/i)).toBeVisible();
  await expect(cart.getByRole('combobox', { name: 'Zone', exact: true })).toBeDisabled();
  await cart.getByRole('button', { name: 'Apply updated delivery fee' }).click({ timeout: 10_000 });
  await expect(cart.getByLabel('Full address')).toHaveValue('Inside street, building 5');
  await expect(cart.getByText('Location confirmed · Maadi · EGP 40.00')).toBeVisible();
  await expect(cart.getByRole('button', { name: 'Place Order' })).toHaveAttribute(
    'aria-description',
    'Payable total EGP 160.00',
  );

  await cart.getByLabel('Full address').fill('Outside street');
  await cart.getByLabel('Full address').blur();
  await expect(cart.getByRole('combobox', { name: 'Zone', exact: true })).toHaveValue('');
  await cart.getByRole('button', { name: 'Find address on map' }).click();
  await map.getByRole('button', { name: 'Search', exact: true }).click();
  await map.getByRole('button', { name: 'Outside street', exact: true }).click();
  await expect(map.getByRole('status')).toContainText('Out of delivery area');
  await map.getByRole('button', { name: 'Confirm location' }).click();
  await expect(cart.getByText('Out of delivery area', { exact: true })).toBeVisible();
  await cart.getByRole('combobox', { name: 'Custom delivery', exact: true }).selectOption(custom);
  await cart.getByLabel('Custom delivery fee', { exact: true }).fill('50');
  await cart.getByLabel('Custom delivery fee', { exact: true }).blur();
  await expect(cart.getByLabel('Custom delivery fee', { exact: true })).toHaveValue('50.00');
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('200');
  await cart.getByLabel('Cash received').blur();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Placed order POS-1' })).toBeVisible();
  const persisted = await page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(['orders', 'outboxEvents']);
    const read = <T>(store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const r = tx.objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const [orders, outbox] = await Promise.all([
      read<unknown>('orders'),
      read<OutboxEvent>('outboxEvents'),
    ]);
    db.close();
    return { orders, outbox };
  }, DATABASE);
  expect(persisted.orders).toHaveLength(1);
  expect(persisted.orders[0]).toMatchObject({
    fulfillment: {
      delivery: {
        zoneId: custom,
        address: 'Outside street',
        location: { latitude: 30.02, longitude: 31.33 },
        finalFeeMinor: 5000,
      },
    },
  });
  const placements = persisted.outbox.filter((event) => event.eventType === 'ORDER_PLACED');
  expect(placements).toHaveLength(1);
  const plan = buildRemoteMaterializationPlanV1(toOperationsSyncEnvelopeV1(placements[0]!));
  const row = plan.mutations.find((m) => m.table === 'orders')!.row;
  expect(row).toMatchObject({
    delivery_zone_id: custom,
    configured_delivery_fee_minor: 8000,
    final_delivery_fee_minor: 5000,
    snapshot_json: {
      fulfillment: { delivery: { location: { latitude: 30.02, longitude: 31.33 } } },
    },
  });
});
