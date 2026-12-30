import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';
import { ADMIN_PERMISSIONS, type DeliveryZonePolygon } from '@tux/admin-contracts';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const zoneId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const secondId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const csrfToken = 'd'.repeat(64);
// Synthetic 256px tiles; provider requests intercepted locally, not geographic evidence.
const mapRasterFixture = Buffer.from(
  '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',
  'base64',
);
const session = {
  principal: {
    employeeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    businessId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    role: 'OWNER',
    permissions: ['delivery.view', 'delivery.manage'],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken,
};
async function mockDelivery(
  page: Page,
  permissions: readonly string[] = session.principal.permissions,
  mapped = false,
) {
  const commands: Record<string, unknown>[] = [];
  const mapRequests: URL[] = [];
  await page.route('https://maps.geoapify.com/**', async (route) => {
    expect((await route.request().allHeaders()).referer).toBe(new URL(page.url()).origin + '/');
    mapRequests.push(new URL(route.request().url()));
    return route.fulfill({ contentType: 'image/png', body: mapRasterFixture });
  });
  let zones: Array<{
    id: string;
    shopId: string;
    name: string;
    feeMinor: number;
    active: boolean;
    version: number;
    boundary?: DeliveryZonePolygon | null;
  }> = [
    { id: zoneId, shopId, name: 'Maadi Core', feeMinor: 2500, active: true, version: 3 },
    { id: secondId, shopId, name: 'Kornish', feeMinor: 4000, active: false, version: 1 },
  ];
  if (mapped) {
    zones[0]!.boundary = {
      kind: 'POLYGON',
      points: [
        { latitude: 30.045, longitude: 31.21 },
        { latitude: 30.055, longitude: 31.22 },
        { latitude: 30.04, longitude: 31.225 },
      ],
    };
    zones[1]!.boundary = {
      kind: 'POLYGON',
      points: [
        { latitude: 30.04, longitude: 31.24 },
        { latitude: 30.05, longitude: 31.25 },
        { latitude: 30.035, longitude: 31.26 },
      ],
    };
  }
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({ json: { ...session, principal: { ...session.principal, permissions } } }),
  );
  await page.route('**/api/admin/delivery**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { shopId, zones } });
    expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
    const c = request.postDataJSON() as Record<string, unknown>;
    commands.push(c);
    if (c.type === 'delivery.zone.delete') zones = zones.filter((z) => z.id !== c.zoneId);
    else if (c.type === 'delivery.zone.upsert') {
      const zone = {
        id: String(c.zoneId ?? 'new-zone'),
        shopId,
        name: String(c.name),
        feeMinor: Number(c.feeMinor),
        active: Boolean(c.active),
        version: Number(c.expectedVersion ?? 0) + 1,
        boundary: c.boundary as DeliveryZonePolygon | null,
      };
      zones = zones.filter((z) => z.id !== zone.id).concat(zone);
    }
    await route.fulfill({ json: { ok: true, version: 4, zoneId: c.zoneId ?? 'new-zone' } });
  });
  return { commands, mapRequests };
}

test('zones directory is the only delivery workspace and redirects retired tabs', async ({
  page,
}) => {
  await mockDelivery(page);
  for (const path of [
    '/delivery',
    '/delivery/zones',
    '/delivery/riders',
    '/delivery?orderId=old-order',
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/delivery$/);
    await expect(page.getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
    await expect(page.getByText('Maadi Core')).toBeVisible();
    await expect(page.getByText('25.00 EGP')).toBeVisible();
    await expect(page.getByText('Unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: /riders|active deliveries/i })).toHaveCount(0);
  }
});
test('owner adds and edits a zone using exact minimal API and availability fields', async ({
  page,
}) => {
  const { commands } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Zahraa El Maadi');
  const feeField = page.getByLabel('Delivery fee (EGP)');
  await expect(feeField).toHaveValue('');
  await expect(feeField).toHaveAttribute('placeholder', '0.00');
  await page.getByRole('button', { name: 'Save zone' }).click();
  expect(commands).toHaveLength(0);
  await feeField.pressSequentially('30.50');
  await expect(feeField).toHaveValue('30.50');
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByText('Zahraa El Maadi')).toBeVisible();
  expect(commands[0]).toEqual({
    type: 'delivery.zone.upsert',
    shopId,
    zoneId: null,
    expectedVersion: null,
    name: 'Zahraa El Maadi',
    feeMinor: 3050,
    active: true,
    boundary: null,
  });
  await page.getByRole('button', { name: /Maadi Core/ }).click();
  await page.getByLabel('Delivery fee (EGP)').fill('35.00');
  await page.getByLabel('Available for delivery').uncheck();
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Maadi Core/ })).toContainText('Unavailable');
  expect(commands[1]).toEqual({
    type: 'delivery.zone.upsert',
    shopId,
    zoneId,
    expectedVersion: 3,
    name: 'Maadi Core',
    feeMinor: 3500,
    active: false,
    boundary: null,
  });
});
test('new zone fee stays empty on mobile and an explicitly typed zero persists', async ({
  page,
}) => {
  const { commands } = await mockDelivery(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  const fee = page.getByLabel('Delivery fee (EGP)');
  await expect(fee).toHaveValue('');
  await capturePremiumScreenshot(page, 'delivery-new-zone-empty-fee');
  await page.getByLabel('Zone name').fill('Free zone');
  await fee.pressSequentially('0');
  await expect(fee).toHaveValue('0');
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Free zone/ })).toBeVisible();
  expect(commands[0]?.feeMinor).toBe(0);
  await page.getByRole('button', { name: /Free zone/ }).click();
  await expect(fee).toHaveValue('0.00');
});
test('owner deletes after confirmation only and preserves remaining zones', async ({ page }) => {
  const { commands } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: /Kornish/ }).click();
  await page.getByRole('button', { name: 'Delete zone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete delivery zone?' });
  await expect(dialog).toContainText('Existing order history is preserved');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(commands).toHaveLength(0);
  await page.getByRole('button', { name: 'Delete zone' }).click();
  await dialog.getByRole('button', { name: 'Delete zone' }).click();
  await expect(page.getByText('Kornish')).toHaveCount(0);
  await expect(page.getByText('Maadi Core')).toBeVisible();
  expect(commands).toEqual([
    { type: 'delivery.zone.delete', shopId, zoneId: secondId, expectedVersion: 1 },
  ]);
});
test('view-only and failed reads have no mutation affordance', async ({ page }) => {
  await mockDelivery(page, ['delivery.view']);
  await page.goto('/delivery');
  await expect(page.getByText('Maadi Core')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add zone' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Maadi Core/ })).toHaveCount(0);
  await page.route('**/api/admin/delivery**', (route) =>
    route.fulfill({ status: 503, json: { error: 'unavailable' } }),
  );
  await page.reload();
  await expect(page.getByText('Delivery zones unavailable')).toBeVisible();
  await expect(page.getByText('No delivery zones yet')).toHaveCount(0);
});
test('responsive delivery zones use the shared inspector, compact detail and safe collapse', async ({
  page,
}) => {
  await mockDelivery(page, ADMIN_PERMISSIONS);
  for (const viewport of premiumVisualViewports(ADMIN_CORE_VIEWPORTS)) {
    await page.setViewportSize(viewport);
    await page.goto('/delivery');
    await expect(page.getByText('Maadi Core')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await capturePremiumScreenshot(page, 'delivery-zones');
    await page.getByRole('button', { name: /Maadi Core/ }).click();
    await expect(page.getByRole('form', { name: 'Delivery zone editor' })).toBeVisible();
    await expect(page.getByLabel('Delivery fee (EGP)')).toHaveValue('25.00');
    // Coverage choice is now an approved first-class control; manual mode
    // must not expose obsolete priority/fallback/coordinate fields.
    await expect(page.getByRole('group', { name: 'Zone coverage' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Manual zone (Operations only)' })).toBeChecked();
    await expect(page.getByLabel(/minimum order|fallback|priority|latitude/i)).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await capturePremiumScreenshot(page, 'delivery-zone-editor');
    if (viewport.width >= 1101) {
      const panel = (await page
        .getByRole('complementary', { name: 'Delivery zone' })
        .boundingBox())!;
      const header = (await page.locator('.admin-topbar').boundingBox())!;
      const list = (await page.locator('.tux-delivery-zone-list').boundingBox())!;
      expect(panel.y).toBeCloseTo(header.y + header.height, 0);
      expect(panel.y + panel.height).toBeCloseTo(viewport.height, 0);
      expect(panel.x - (list.x + list.width)).toBeLessThanOrEqual(24);
      expect(panel.x - (list.x + list.width)).toBeGreaterThanOrEqual(0);
      await page.getByLabel('Zone name').fill('Draft name');
      await page.getByRole('button', { name: 'Collapse delivery zone' }).click();
      await expect(page.getByRole('button', { name: 'Reopen delivery zone' })).toBeVisible();
      await page.getByRole('button', { name: 'Reopen delivery zone' }).click();
      await expect(page.getByLabel('Zone name')).toHaveValue('Draft name');
      page.once('dialog', (dialog) => dialog.accept());
    } else await expect(page.getByRole('link', { name: /Back to delivery zones/i })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Maadi Core')).toBeVisible();
  }
});

test('revision changes do not replace actively edited delivery form; refresh catches up after closing it', async ({
  page,
}) => {
  await mockDelivery(page);
  let revision = '0',
    probes = 0,
    reads = 0;
  let zone = { id: zoneId, shopId, name: 'Maadi Core', feeMinor: 2500, active: true, version: 3 };
  await page.route(/\/api\/admin\/session\?revisions=1$/, (route) => {
    probes++;
    return route.fulfill({
      json: {
        shopId,
        scopes: {
          configuration: revision,
          orders: '0',
          inventory: '0',
          purchasing: '0',
          finance: '0',
          staff: '0',
          customers: '0',
          whatsapp: '0',
        },
      },
    });
  });
  await page.route('**/api/admin/delivery**', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    reads++;
    return route.fulfill({ json: { shopId, zones: [zone] } });
  });
  await page.goto('/delivery');
  await expect(page.getByText('Maadi Core')).toBeVisible();
  await expect.poll(() => probes, { timeout: 7_000 }).toBeGreaterThanOrEqual(2);
  await page.getByRole('button', { name: /Maadi Core/ }).click();
  await page.getByLabel('Zone name').fill('My unsaved edit');
  const before = reads,
    priorProbes = probes;
  revision = '1';
  zone = { ...zone, name: 'Updated elsewhere', version: 4 };
  await page.waitForTimeout(5400);
  await expect(page.getByLabel('Zone name')).toHaveValue('My unsaved edit');
  expect(reads).toBe(before);
  expect(probes).toBe(priorProbes);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Updated elsewhere')).toBeVisible({ timeout: 7000 });
});

test('owner can save geographic boundary and retain it across reload while manual zone remains selectable', async ({
  page,
}) => {
  const { commands } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('GPS Area');
  await page.getByLabel('Delivery fee (EGP)').fill('30');
  await page.getByLabel('Map delivery area').check();
  for (const [lat, lng] of [
    ['30', '31'],
    ['30.02', '31'],
    ['30', '31.02'],
  ]) {
    await page.getByLabel('Latitude', { exact: true }).fill(lat!);
    await page.getByLabel('Longitude', { exact: true }).fill(lng!);
    await page.getByRole('button', { name: 'Add point' }).click();
  }
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  await expect(page.getByText(/Boundary ready/)).toBeVisible();
  // Do not publish a synthetic fixture raster as real visual map evidence.
  if (!process.env.VITE_GEOAPIFY_API_KEY)
    await capturePremiumScreenshot(page, 'delivery-geographic-boundary');
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /GPS Area/ })).toBeVisible();
  expect(commands[0]?.boundary).toEqual({
    kind: 'POLYGON',
    points: [
      { latitude: 30, longitude: 31 },
      { latitude: 30.02, longitude: 31 },
      { latitude: 30, longitude: 31.02 },
    ],
  });
  await page.getByRole('button', { name: /GPS Area/ }).click();
  await expect(page.getByLabel('Map delivery area')).toBeChecked();
  await expect(page.getByText(/Boundary ready/)).toBeVisible();
  await page.getByLabel('Manual zone (Operations only)').check();
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /GPS Area/ })).toContainText(
    'Manual · Operations only',
  );
  expect(commands[1]).toMatchObject({
    type: 'delivery.zone.upsert',
    zoneId: 'new-zone',
    expectedVersion: 1,
    boundary: null,
    feeMinor: 3000,
  });
  await page.getByRole('button', { name: /GPS Area/ }).click();
  await expect(page.getByLabel('Manual zone (Operations only)')).toBeChecked();
});

test('unavailable map imagery cannot create a geographic point', async ({ page }) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  const { commands } = await mockDelivery(page);
  await page.route('https://maps.geoapify.com/**', (route) => route.abort('failed'));
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Unavailable map');
  await page.getByLabel('Delivery fee (EGP)').fill('30');
  await page.getByLabel('Map delivery area').check();
  await expect(page.getByRole('alert')).toContainText(
    'Map unavailable. Enter verified coordinates below or use a manual zone.',
  );
  await expect(page.getByLabel('Click to add boundary point')).toHaveCount(0);
  await page.getByRole('group', { name: 'Delivery area map' }).click();
  await expect(page.getByText('0 of 3 points needed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save zone' })).toBeDisabled();
  expect(commands).toHaveLength(0);
  await page.getByLabel('Latitude', { exact: true }).fill('30');
  await page.getByLabel('Longitude', { exact: true }).fill('31');
  await page.getByRole('button', { name: 'Add point' }).click();
  await expect(page.getByText('1 of 3 points needed')).toBeVisible();
});

test('pointer-drawn geographic boundary persists exact Web Mercator coordinates after reopening', async ({
  page,
}) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  const { commands, mapRequests } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Pointer area');
  await page.getByLabel('Delivery fee (EGP)').fill('30.50');
  await page.getByLabel('Map delivery area').check();
  await page.getByRole('button', { name: 'Draw boundary' }).click();
  const overlay = page.getByLabel('Click to add boundary point');
  await expect(overlay).toBeVisible();
  expect(
    mapRequests.every((url) => /^\/v1\/tile\/osm-bright\/13\/\d+\/\d+\.png$/.test(url.pathname)),
  ).toBe(true);
  expect(new Set(mapRequests.map((url) => url.pathname)).size).toBeGreaterThan(1);
  await expect(page.getByRole('link', { name: 'Geoapify' })).toHaveAttribute(
    'href',
    'https://www.geoapify.com/',
  );
  await expect(page.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeVisible();
  await expect(page.getByRole('link', { name: '© OpenMapTiles' })).toBeVisible();
  // Capture the browser-delivered integer client coordinates independently of
  // the implementation. This avoids brittle rounding assumptions under CDP.
  await overlay.evaluate((node) => {
    node.parentElement!.addEventListener('pointerup', (event) => {
      const box = node.getBoundingClientRect();
      const e = event as MouseEvent;
      node.setAttribute(
        'data-test-click',
        JSON.stringify({
          x: ((e.clientX - box.left) * 640) / box.width - 320,
          y: ((e.clientY - box.top) * 640) / box.height - 320,
        }),
      );
    });
  });
  const scale = 256 * 2 ** 13;
  const centerMercator = Math.log(Math.tan(Math.PI / 4 + (30.0444 * Math.PI) / 360));
  const expected: { latitude: number; longitude: number }[] = [];
  await overlay.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const box = (await overlay.boundingBox())!;
  for (const [x, y] of [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.5, 0.8],
  ]) {
    await page.mouse.click(box.x + box.width * x!, box.y + box.height * y!);
    const delta = JSON.parse((await overlay.getAttribute('data-test-click'))!) as {
      x: number;
      y: number;
    };
    const longitude = Number((31.2357 + (delta.x * 360) / scale).toFixed(6));
    const latitude = Number(
      (
        ((2 * Math.atan(Math.exp(centerMercator - (delta.y * 2 * Math.PI) / scale)) - Math.PI / 2) *
          180) /
        Math.PI
      ).toFixed(6),
    );
    expected.push({ latitude, longitude });
  }
  await expect(overlay.locator('circle')).toHaveCount(3);
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  await expect(page.getByText(/Boundary ready/)).toBeVisible();
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Pointer area/ })).toBeVisible();
  expect(commands[0]).toMatchObject({
    name: 'Pointer area',
    feeMinor: 3050,
    active: true,
    boundary: { kind: 'POLYGON', points: expected },
  });
  await page.reload();
  await page.getByRole('button', { name: /Pointer area/ }).click();
  await expect(page.getByLabel('Map delivery area')).toBeChecked();
  await page.getByRole('button', { name: 'Edit boundary' }).click();
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('circle')).toHaveCount(3);
  for (const point of expected)
    await expect(
      page.getByText(`${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`, {
        exact: false,
      }),
    ).toBeVisible();
  expect(commands).toHaveLength(1);
});

for (const width of [390, 1440]) {
  test(`manual zone and unavailable map are distinct at ${width}px`, async ({ page }, info) => {
    const hasMapKey = Boolean(process.env.VITE_GEOAPIFY_API_KEY);
    await mockDelivery(page);
    await page.route('https://maps.geoapify.com/**', (route) => route.abort('failed'));
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/delivery');
    await page.getByRole('button', { name: 'Add zone' }).click();
    await expect(page.getByLabel('Manual zone (Operations only)')).toBeChecked();
    await expect(page.getByLabel('Latitude', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('manual-zone.png') });
    await page.getByLabel('Map delivery area').check();
    await expect(
      page.getByText(
        hasMapKey
          ? 'Map unavailable. Enter verified coordinates below or use a manual zone.'
          : 'Map not connected. Enter verified coordinates below or use a manual zone.',
      ),
    ).toBeVisible();
    await expect(page.getByLabel('Click to add boundary point')).toHaveCount(0);
    for (const field of [
      page.getByLabel('Latitude', { exact: true }),
      page.getByLabel('Longitude', { exact: true }),
    ]) {
      await expect(field).toBeVisible();
      expect(
        await field.evaluate((node) => Number.parseFloat(getComputedStyle(node).borderTopWidth)),
      ).toBeGreaterThanOrEqual(1);
    }
    await expect(page.getByText('0 of 3 points needed')).toBeVisible();
    await page.screenshot({ path: info.outputPath('map-not-connected.png') });
    await page.getByLabel('Manual zone (Operations only)').check();
    await expect(page.getByLabel('Latitude', { exact: true })).toHaveCount(0);
  });
}

test('navigate by dragging and zooming, then draw only after selecting Draw boundary', async ({
  page,
}) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  const { commands } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Navigated GPS zone');
  await page.getByLabel('Delivery fee (EGP)').fill('35');
  await page.getByLabel('Map delivery area').check();
  const map = page.getByRole('group', { name: 'Delivery area map' });
  await expect(page.getByRole('button', { name: 'Navigate', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByText('0 of 3 points needed')).toBeVisible();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.6, { steps: 10 });
  await page.mouse.up();
  await expect(map).not.toHaveAttribute('data-center', '31.2357,30.0444');
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await expect(page.getByText('0 of 3 points needed')).toBeVisible();
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -120);
  await expect(map).toHaveAttribute('data-zoom', '14');
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await page.getByRole('button', { name: 'Draw boundary' }).click();
  const overlay = page.getByLabel('Click to add boundary point');
  await expect(overlay).toBeVisible();
  await map.scrollIntoViewIfNeeded();
  const drawBox = (await map.boundingBox())!;
  await page.mouse.move(drawBox.x + drawBox.width * 0.3, drawBox.y + drawBox.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(drawBox.x + drawBox.width * 0.6, drawBox.y + drawBox.height * 0.55, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await expect(overlay).toBeVisible();
  await expect(page.getByText('0 of 3 points needed')).toBeVisible();
  const [centerLng, centerLat] = (await map.getAttribute('data-center'))!
    .split(',')
    .map(Number) as [number, number];
  const scale = 256 * 2 ** Number(await map.getAttribute('data-zoom'));
  const mer = Math.log(Math.tan(Math.PI / 4 + (centerLat * Math.PI) / 360));
  await map.evaluate((node) =>
    node.addEventListener('pointerup', (event) => {
      const e = event as PointerEvent;
      const rect = node.getBoundingClientRect();
      node.setAttribute(
        'data-test-pointer',
        JSON.stringify({
          x: ((e.clientX - rect.left) * 640) / rect.width - 320,
          y: ((e.clientY - rect.top) * 640) / rect.height - 320,
        }),
      );
    }),
  );
  const expected = [];
  for (const [x, y] of [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.5, 0.75],
  ]) {
    await page.mouse.click(drawBox.x + drawBox.width * x!, drawBox.y + drawBox.height * y!);
    const delta = JSON.parse((await map.getAttribute('data-test-pointer'))!) as {
      x: number;
      y: number;
    };
    expected.push({
      longitude: Number((centerLng + (delta.x * 360) / scale).toFixed(6)),
      latitude: Number(
        (
          ((2 * Math.atan(Math.exp(mer - (delta.y * 2 * Math.PI) / scale)) - Math.PI / 2) * 180) /
          Math.PI
        ).toFixed(6),
      ),
    });
  }
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  await expect(page.getByText(/Boundary ready/)).toBeVisible();
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Navigated GPS zone/ })).toBeVisible();
  expect((commands[0]?.boundary as DeliveryZonePolygon).points).toEqual(expected);
});

test('large map shows stable named saved polygons, distinguishes unavailable coverage and supports keyboard navigation', async ({
  page,
}, info) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  const { commands } = await mockDelivery(page, session.principal.permissions, true);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Map delivery area').check();
  const map = page.getByRole('group', { name: 'Delivery area map' });
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  expect((await map.boundingBox())!.height).toBeGreaterThan(300);
  const a = map.locator('[data-zone-id="' + zoneId + '"]');
  const b = map.locator('[data-zone-id="' + secondId + '"]');
  await expect(a).toHaveAttribute('aria-label', 'Maadi Core · Available · 25.00 EGP');
  await expect(b).toHaveAttribute('aria-label', 'Kornish · Unavailable · 40.00 EGP');
  await expect(b).toHaveAttribute('stroke-dasharray', '6 4');
  const colorA = await a.getAttribute('stroke');
  const colorB = await b.getAttribute('stroke');
  expect(colorA).not.toBe(colorB);
  await page.getByRole('button', { name: 'Expand map' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delivery zone map workspace' });
  await expect(dialog).toBeVisible();
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  expect((await map.boundingBox())!.width).toBeGreaterThan(550);
  await expect(a).toHaveAttribute('stroke', colorA!);
  await expect(b).toHaveAttribute('stroke', colorB!);
  await b.focus();
  await expect(dialog.getByRole('status').filter({ hasText: 'Kornish' })).toContainText(
    'Unavailable',
  );
  await page.screenshot({ path: info.outputPath('desktop-large-map-fixture.png') });
  await map.focus();
  const center = await map.getAttribute('data-center');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => await map.getAttribute('data-center')).not.toBe(center);
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  const zoom = Number(await map.getAttribute('data-zoom'));
  await dialog.getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(async () => Number(await map.getAttribute('data-zoom'))).toBe(zoom - 1);
  await expect(map.locator('svg')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await dialog.getByRole('button', { name: 'Draw boundary' }).click();
  await map.scrollIntoViewIfNeeded();
  await map.click({ position: { x: 110, y: 100 } });
  await expect(dialog.getByText('1 of 3 points needed')).toBeVisible();
  await dialog.getByRole('button', { name: 'Undo point' }).click();
  await expect(dialog.getByText('0 of 3 points needed')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Map delivery area')).toBeChecked();
  expect(commands).toHaveLength(0);
});

test.describe('touch map workspace', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  test('touch pan, pinch and tap preserve the draft and never create accidental points', async ({
    page,
  }, info) => {
    test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
    const { commands } = await mockDelivery(page, session.principal.permissions, true);
    await page.goto('/delivery');
    await page.getByRole('button', { name: 'Add zone' }).click();
    await page.getByLabel('Zone name').fill('Touch area');
    await page.getByLabel('Delivery fee (EGP)').fill('33');
    await page.getByLabel('Map delivery area').check();
    await page.getByRole('button', { name: 'Expand map' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delivery zone map workspace' });
    const map = dialog.getByRole('group', { name: 'Delivery area map' });
    await expect(map.locator('svg')).toBeVisible();
    await expect(map).toHaveAttribute('data-map-ready', 'true');
    await map.scrollIntoViewIfNeeded();
    const box = (await map.boundingBox())!;
    expect(box.width).toBeGreaterThan(300);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('mobile-large-map-fixture.png') });
    await dialog.getByRole('button', { name: 'Draw boundary' }).tap();
    await map.scrollIntoViewIfNeeded();
    const pos = (await map.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const touch = (x: number, y: number, id: number) => ({
      x: pos.x + x * pos.width,
      y: pos.y + y * pos.height,
      id,
    });
    const oldCenter = await map.getAttribute('data-center');
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [touch(0.35, 0.35, 1)],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [touch(0.62, 0.55, 1)],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => await map.getAttribute('data-center')).not.toBe(oldCenter);
    await expect(map.locator('svg')).toBeVisible();
    await expect(map).toHaveAttribute('data-map-ready', 'true');
    await expect(dialog.getByText('0 of 3 points needed')).toBeVisible();
    const zoom = Number(await map.getAttribute('data-zoom'));
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [touch(0.4, 0.5, 1), touch(0.6, 0.5, 2)],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [touch(0.3, 0.5, 1), touch(0.7, 0.5, 2)],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await map.getAttribute('data-zoom'))).toBe(zoom + 1);
    await expect(map.locator('svg')).toBeVisible();
    await expect(map).toHaveAttribute('data-map-ready', 'true');
    await expect(dialog.getByText('0 of 3 points needed')).toBeVisible();
    for (const [x, y] of [
      [0.25, 0.25],
      [0.75, 0.25],
      [0.75, 0.75],
      [0.25, 0.75],
    ]) {
      await page.touchscreen.tap(pos.x + pos.width * x!, pos.y + pos.height * y!);
    }
    await expect(dialog.getByText('4 points · Keep drawing or finish')).toBeVisible();
    const vertex = map.locator('[data-vertex-index="1"]');
    const before = await vertex.getAttribute('cx');
    const centerBefore = await map.getAttribute('data-center');
    const vbox = (await vertex.boundingBox())!;
    const vx = vbox.x + vbox.width / 2,
      vy = vbox.y + vbox.height / 2;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: vx, y: vy, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: vx + 14, y: vy + 7, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(vertex).not.toHaveAttribute('cx', before!);
    await expect(map).toHaveAttribute('data-center', centerBefore!);
    await expect(map.locator('[data-vertex-index]')).toHaveCount(4);
    // Settle programmatic scrolling before a genuine touchscreen tap.
    const finish = dialog.getByRole('button', { name: 'Finish drawing' });
    await finish.scrollIntoViewIfNeeded();
    await expect(finish).toBeEnabled();
    await finish.evaluate(async (el) => {
      const position = () => el.getBoundingClientRect().y;
      let previous = position(),
        stable = 0;
      while (stable < 4) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const next = position();
        stable = next === previous ? stable + 1 : 0;
        previous = next;
      }
    });
    await page.screenshot({ path: info.outputPath('mobile-custom-polygon-edit-fixture.png') });
    await finish.tap();
    await expect(dialog.getByText('Boundary ready · 4 points')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close large map' }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Boundary ready · 4 points', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save zone' }).tap();
    await expect(page.getByRole('button', { name: /Touch area/ })).toBeVisible();
    expect((commands[0]?.boundary as DeliveryZonePolygon).points).toHaveLength(4);
  });
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  test(`tiled map stays visible and navigable during slow panning and zoom at ${viewport.width}px`, async ({
    page,
  }, info) => {
    test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
    const { commands } = await mockDelivery(page, session.principal.permissions, true);
    const requests: string[] = [];
    let slow = false;
    await page.route('https://maps.geoapify.com/**', async (route) => {
      requests.push(new URL(route.request().url()).pathname);
      if (slow) await new Promise((resolve) => setTimeout(resolve, 900));
      await route.fulfill({
        contentType: 'image/png',
        body: mapRasterFixture,
        headers: { 'cache-control': 'public,max-age=3600' },
      });
    });
    await page.setViewportSize(viewport);
    await page.goto('/delivery');
    await page.getByRole('button', { name: 'Add zone' }).click();
    await page.getByLabel('Map delivery area').check();
    const map = page.getByRole('group', { name: 'Delivery area map' });
    await expect(map).toHaveAttribute('data-map-ready', 'true');
    await map.scrollIntoViewIfNeeded();
    const box = (await map.boundingBox())!;
    const initial = await map.locator('[data-tile-id][data-ready="true"]').count();
    expect(initial).toBeGreaterThan(4);
    expect(initial).toBeLessThanOrEqual(25);
    const before = requests.length;
    slow = true;
    // Small pan reuses overlapping identities; no one-shot replacement of the viewport.
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.53, box.y + box.height * 0.5, { steps: 8 });
    await expect(map.locator('[data-tile-id][data-ready="true"]').first()).toBeVisible();
    expect(requests.length).toBe(before);
    await page.mouse.up();
    await expect(map.locator('[data-tile-id][data-ready="true"]').first()).toBeVisible();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(map.locator('[data-tile-id][data-ready="true"]').first()).toBeVisible();
    // While new imagery is held, another navigation gesture must still be accepted.
    const center = await map.getAttribute('data-center');
    await map.focus();
    await page.keyboard.press('ArrowRight');
    await expect(map).not.toHaveAttribute('data-center', center!);
    await expect(map.locator('[data-tile-id][data-ready="true"]').first()).toBeVisible();
    await expect(map).toHaveAttribute('data-map-ready', 'true');
    await expect(page.getByText('0 of 3 points needed')).toBeVisible();
    expect(requests.every((url) => url.includes('/v1/tile/osm-bright/'))).toBe(true);
    expect(commands).toHaveLength(0);
    expect(
      await map.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const tiles = [
          ...node.querySelectorAll<HTMLImageElement>('[data-tile-id][data-ready="true"]'),
        ]
          .filter(
            (image) =>
              image.complete &&
              image.naturalWidth === 256 &&
              getComputedStyle(image).visibility === 'visible',
          )
          .map((image) => image.getBoundingClientRect());
        // Sample corners, edges, and center across the ACTUAL rendered map.
        // A single visible tile in the top-left cannot satisfy this regression.
        return [0.02, 0.25, 0.5, 0.75, 0.98].every((x) =>
          [0.02, 0.25, 0.5, 0.75, 0.98].every((y) =>
            tiles.some((box) => {
              const px = rect.left + rect.width * x,
                py = rect.top + rect.height * y;
              return box.left <= px && px < box.right && box.top <= py && py < box.bottom;
            }),
          ),
        );
      }),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('tiled-map-settled.png') });
  });
}

test('owner searches the map, confirms canonical restaurant location, and reloads the reference', async ({
  page,
}, info) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDelivery(page, ADMIN_PERMISSIONS);
  let restaurant = {
    id: shopId,
    name: 'TUX Maadi',
    active: true,
    address: null as string | null,
    contactPhone: null,
    latitude: null as number | null,
    longitude: null as number | null,
  };
  const settingsCommands: Record<string, unknown>[] = [];
  await page.route('**/api/admin/settings**', async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON() as Record<string, unknown>;
      settingsCommands.push(data);
      expect(route.request().headers()['x-tux-admin-csrf']).toBe(csrfToken);
      restaurant = {
        ...restaurant,
        latitude: Number(data.latitude),
        longitude: Number(data.longitude),
        address: String(data.address),
      };
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json: {
        shop: restaurant,
        settingsVersion: settingsCommands.length + 7,
        weeklyHours: [],
        specialHours: [],
        publishedRestaurant: null,
      },
    });
  });
  await page.route('https://api.geoapify.com/v1/geocode/search**', (route) =>
    route.fulfill({
      json: {
        features: [
          { properties: { formatted: 'Synthetic test address, Cairo', lat: 30.1, lon: 31.2 } },
        ],
      },
    }),
  );
  await page.goto('/delivery');
  await expect(page.getByText('Restaurant location not set')).toBeVisible();
  await page.getByLabel('Search map address').fill('Test address');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'Synthetic test address, Cairo' }).click();
  const map = page.getByRole('group', { name: 'Delivery area map' });
  await expect(map).toHaveAttribute('data-center', '31.2,30.1');
  await page.getByRole('button', { name: 'Use map centre' }).click();
  await page
    .getByLabel('Restaurant address', { exact: true })
    .fill('Synthetic test address, Cairo');
  // Location edits must use the same discard guard as polygon drafts.
  let confirmedDiscard = false;
  page.once('dialog', async (dialog) => {
    confirmedDiscard = dialog.message().includes('Discard unsaved changes');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: 'Add zone' }).click();
  expect(confirmedDiscard).toBe(true);
  await expect(page.getByLabel('Restaurant address', { exact: true })).toHaveValue(
    'Synthetic test address, Cairo',
  );
  await expect(page.getByRole('heading', { name: 'New delivery zone' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm restaurant location' }).click();
  await expect.poll(() => settingsCommands.length).toBe(1);
  expect(settingsCommands[0]).toMatchObject({
    type: 'shop.identity.update',
    confirmLocation: true,
    publishRestaurant: true,
    expectedSettingsVersion: 7,
    latitude: 30.1,
    longitude: 31.2,
  });
  await page.reload();
  await expect(page.getByText('Synthetic test address, Cairo')).toBeVisible();
  await expect(map).toHaveAttribute('data-center', '31.2,30.1');
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await page.screenshot({
    path: info.outputPath('confirmed-restaurant-location.png'),
    fullPage: true,
  });
});

test('custom polygon stays editable after three points, requires finish, and supports vertex edits and overlap review', async ({
  page,
}) => {
  test.skip(!process.env.VITE_GEOAPIFY_API_KEY, 'Requires fixture map key at Vite build time');
  const { commands } = await mockDelivery(page, session.principal.permissions, true);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Custom area');
  await page.getByLabel('Delivery fee (EGP)').fill('35');
  await page.getByLabel('Map delivery area').check();
  await expect(page.getByText('3 minimum, up to 100 points')).toBeVisible();
  for (const [lat, lng] of [
    ['30.039', '31.205'],
    ['30.06', '31.205'],
    ['30.06', '31.23'],
    ['30.039', '31.23'],
  ]) {
    await page.getByLabel('Latitude', { exact: true }).fill(lat!);
    await page.getByLabel('Longitude', { exact: true }).fill(lng!);
    await page.getByRole('button', { name: 'Add point', exact: true }).click();
  }
  await expect(page.getByRole('button', { name: 'Save zone' })).toBeDisabled();
  await expect(page.getByText(/Overlaps Maadi Core/)).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath('custom-polygon-draft.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  await expect(page.getByRole('button', { name: 'Save zone' })).toBeEnabled();
  await page.getByRole('button', { name: 'Edit boundary' }).click();
  await page.getByRole('button', { name: 'Fit zones' }).click();
  const map = page.getByRole('group', { name: 'Delivery area map' });
  await expect(map).toHaveAttribute('data-map-ready', 'true');
  await map.scrollIntoViewIfNeeded();
  const vertex = map.locator('[data-vertex-index="1"]');
  const before = await vertex.getAttribute('cx');
  const bounds = (await vertex.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 12, bounds.y + bounds.height / 2 - 9, {
    steps: 6,
  });
  await page.mouse.up();
  await expect(vertex).not.toHaveAttribute('cx', before!);
  await page.getByRole('button', { name: 'Insert point after 2' }).click();
  await expect(map.locator('[data-vertex-index]')).toHaveCount(5);
  await page.getByRole('button', { name: 'Remove point 3' }).click();
  await expect(map.locator('[data-vertex-index]')).toHaveCount(4);
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Custom area/ })).toBeVisible();
  expect((commands[0]?.boundary as DeliveryZonePolygon).points).toHaveLength(4);
  expect(commands[0]?.feeMinor).toBe(3500);
});

test('rejects crossed boundary until repaired and preserves changes with undo', async ({
  page,
}) => {
  const { commands } = await mockDelivery(page);
  await page.goto('/delivery');
  await page.getByRole('button', { name: 'Add zone' }).click();
  await page.getByLabel('Zone name').fill('Crossed zone');
  await page.getByLabel('Delivery fee (EGP)').fill('10');
  await page.getByLabel('Map delivery area').check();
  for (const [lat, lng] of [
    ['30', '31'],
    ['30.02', '31.02'],
    ['30', '31.02'],
    ['30.02', '31'],
  ]) {
    await page.getByLabel('Latitude', { exact: true }).fill(lat!);
    await page.getByLabel('Longitude', { exact: true }).fill(lng!);
    await page.getByRole('button', { name: 'Add point', exact: true }).click();
  }
  await expect(page.getByText(/Boundary is invalid/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finish drawing' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save zone' })).toBeDisabled();
  await page.getByRole('button', { name: 'Undo point' }).click();
  await expect(page.getByRole('button', { name: 'Finish drawing' })).toBeEnabled();
  await page.getByRole('button', { name: 'Finish drawing' }).click();
  expect(commands).toHaveLength(0);
  await page.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByRole('button', { name: /Crossed zone/ })).toBeVisible();
  expect((commands[0]?.boundary as DeliveryZonePolygon).points).toHaveLength(3);
});
