import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';
import { ADMIN_PERMISSIONS, type DeliveryZonePolygon } from '@tux/admin-contracts';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const zoneId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const secondId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const csrfToken = 'd'.repeat(64);
// A synthetic 640×360 PNG is used only for pointer-coordinate QA, never as
// geographic evidence. All provider requests are intercepted locally.
const mapRasterFixture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAoAAAAFoCAAAAADiWRWNAAACkUlEQVR42u3SQREAAAzCMPy7xAky9lgiodcUDkUCDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADIgBJcCAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQAwIBsSAYEC+GZAQMlpwjpxsAAAAAElFTkSuQmCC',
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
    await expect(page.getByLabel(/minimum order|coverage|fallback|priority|latitude/i)).toHaveCount(
      0,
    );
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
  await expect(page.getByText('Boundary ready')).toBeVisible();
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
  await expect(page.getByText('Boundary ready')).toBeVisible();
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
  await page.getByRole('button', { name: 'Save zone' }).click();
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
  const overlay = page.getByLabel('Click to add boundary point');
  await expect(overlay).toBeVisible();
  expect(mapRequests[0]?.pathname).toBe('/v1/staticmap');
  expect(mapRequests[0]?.searchParams.get('center')).toBe('lonlat:31.2357,30.0444');
  expect(mapRequests[0]?.searchParams.get('width')).toBe('640');
  expect(mapRequests[0]?.searchParams.get('height')).toBe('360');
  expect(mapRequests[0]?.searchParams.get('zoom')).toBe('13');
  expect(mapRequests[0]?.searchParams.get('attribution')).toBe('default');
  await expect(page.getByRole('link', { name: 'Geoapify' })).toHaveAttribute(
    'href',
    'https://www.geoapify.com/',
  );
  await expect(page.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeVisible();
  await expect(page.getByRole('link', { name: '© OpenMapTiles' })).toBeVisible();
  // Capture the browser-delivered integer client coordinates independently of
  // the implementation. This avoids brittle rounding assumptions under CDP.
  await overlay.evaluate((node) => {
    node.addEventListener('click', (event) => {
      const box = node.getBoundingClientRect();
      const e = event as MouseEvent;
      node.setAttribute(
        'data-test-click',
        JSON.stringify({
          x: ((e.clientX - box.left) * 640) / box.width - 320,
          y: ((e.clientY - box.top) * 360) / box.height - 180,
        }),
      );
    });
  });
  const scale = 256 * 2 ** 13;
  const centerMercator = Math.log(Math.tan(Math.PI / 4 + (30.0444 * Math.PI) / 360));
  const expected: { latitude: number; longitude: number }[] = [];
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
  await expect(page.getByText('Boundary ready')).toBeVisible();
  await expect(overlay.locator('circle')).toHaveCount(3);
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
