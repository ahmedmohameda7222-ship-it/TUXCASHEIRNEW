import { captureAdminSequence } from './adminViewportSequence';
import { expect, test, type Page } from '@playwright/test';
import type { RestaurantControlWorkspace } from '@tux/admin-contracts';
const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const csrf = 's'.repeat(64);
async function mockRestaurant(page: Page) {
  const workspace: RestaurantControlWorkspace = {
    shop: {
      id: shopId,
      name: 'TUX Maadi',
      active: true,
      lifecycleState: 'ACTIVE',
      address: 'Zahraa El Maadi',
      contactPhone: '01012345678',
      latitude: 30,
      longitude: 31,
      timezone: 'Africa/Cairo',
      temporaryClosed: false,
      onlineOrdersPaused: false,
    },
    settingsVersion: 7,
    weeklyHours: [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        serviceKind: 'OPEN',
        dayOfWeek: 1,
        timezone: 'Africa/Cairo',
        opensLocal: '12:00:50',
        closesLocal: '01:00:56',
        active: true,
      },
    ],
    specialHours: [],
    publishedRestaurant: {
      name: 'TUX Maadi',
      address: 'Zahraa El Maadi',
      contactPhone: '01012345678',
      weeklyHours: [],
      specialHours: [],
    },
  };
  workspace.publishedRestaurant!.weeklyHours = structuredClone(workspace.weeklyHours);
  workspace.weeklyHours.push({
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    serviceKind: 'ONLINE',
    dayOfWeek: 2,
    timezone: 'Africa/Cairo',
    opensLocal: '09:00:00',
    closesLocal: '10:00:00',
    active: true,
  });
  const writes: Record<string, unknown>[] = [];
  const pinWrites: unknown[] = [];
  let signedOut = false;
  const release = { enabled: true, version: 2 };
  const releaseWrites: Record<string, unknown>[] = [];
  await page.route('**/api/admin/session', async (route) => {
    if (route.request().method() === 'POST') {
      pinWrites.push(route.request().postDataJSON());
      signedOut = true;
      await route.fulfill({ json: { ok: true } });
      return;
    }
    if (signedOut) {
      await route.fulfill({ status: 401, json: { error: 'session_required' } });
      return;
    }
    await route.fulfill({
      json: {
        principal: {
          employeeId: 'owner',
          businessId: 'business',
          role: 'OWNER',
          displayName: 'Ahmed',
          permissions: ['settings.manage', 'delivery.manage'],
          shopIds: [shopId],
          shopSummaries: [
            {
              id: shopId,
              name: workspace.shop.name,
              active: true,
              temporaryClosed: workspace.shop.temporaryClosed,
            },
          ],
        },
        csrfToken: csrf,
      },
    });
  });
  await page.route('**/api/admin/settings**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      if (new URL(request.url()).searchParams.get('view') === 'public-delivery-release') {
        await route.fulfill({ json: release });
        return;
      }
      expect(new URL(request.url()).searchParams.get('view')).toBe('restaurant');
      await route.fulfill({ json: workspace });
      return;
    }
    expect(request.headers()['x-tux-admin-csrf']).toBe(csrf);
    const c = request.postDataJSON() as Record<string, unknown>;
    if (c.type === 'shop.public-delivery-release.update') {
      releaseWrites.push(c);
      expect(c.expectedVersion).toBe(release.version);
      release.enabled = Boolean(c.enabled);
      release.version++;
      await route.fulfill({ json: { ok: true, ...release } });
      return;
    }
    writes.push(c);
    expect(c.expectedSettingsVersion).toBe(workspace.settingsVersion);
    if (c.type === 'shop.operational-state.update') {
      workspace.shop.temporaryClosed = Boolean(c.temporaryClosed);
      workspace.shop.onlineOrdersPaused = Boolean(c.onlineOrdersPaused);
    }
    if (c.type === 'shop.identity.update') {
      workspace.shop.name = String(c.name);
      workspace.shop.contactPhone = c.contactPhone as string;
      workspace.shop.address = c.address as string;
      workspace.publishedRestaurant!.name = workspace.shop.name;
      workspace.publishedRestaurant!.address = workspace.shop.address;
      workspace.publishedRestaurant!.contactPhone = workspace.shop.contactPhone;
    }
    if (c.type === 'shop.weekly-hours.upsert') {
      const id = typeof c.hoursId === 'string' ? c.hoursId : 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const row = {
        id,
        serviceKind: c.serviceKind as 'OPEN' | 'ONLINE' | 'DELIVERY',
        dayOfWeek: Number(c.dayOfWeek),
        timezone: 'Africa/Cairo' as const,
        opensLocal: String(c.opensLocal),
        closesLocal: String(c.closesLocal),
        active: Boolean(c.active),
      };
      workspace.weeklyHours = [...workspace.weeklyHours.filter((item) => item.id !== id), row];
      workspace.publishedRestaurant!.weeklyHours = [
        ...workspace.publishedRestaurant!.weeklyHours.filter((item) => item.id !== id),
        structuredClone(row),
      ];
    }
    if (c.type === 'shop.special-hours.upsert') {
      workspace.specialHours = [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          serviceKind: 'OPEN',
          serviceDate: String(c.serviceDate),
          timezone: 'Africa/Cairo',
          closed: Boolean(c.closed),
          opensLocal: null,
          closesLocal: null,
          note: null,
        },
      ];
      workspace.publishedRestaurant!.specialHours = structuredClone(workspace.specialHours);
    }
    workspace.settingsVersion++;
    await route.fulfill({ json: { ok: true } });
  });
  return { writes, pinWrites, releaseWrites };
}
for (const width of [390, 1440]) {
  test(`restaurant and account controls on ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { writes, pinWrites, releaseWrites } = await mockRestaurant(page);
    await page.goto('/settings/shop');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Shop', { exact: true })).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'User menu' });
    await expect(menu).toBeVisible();
    expect((await menu.boundingBox())!.x).toBeGreaterThan(width / 2);
    await menu.click();
    await expect(page.getByRole('button', { name: 'My profile' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.screenshot({
      path: `test-results/restaurant-user-menu-${width}.png`,
      fullPage: true,
    });
    await menu.click();
    await page.getByRole('button', { name: 'Manage restaurant' }).click();
    const panel = page.getByRole('complementary', { name: 'Restaurant' });
    await expect(panel.getByText('Zahraa El Maadi')).toBeVisible();
    await expect(page.getByText('No special hours.')).toBeVisible();
    await expect(panel.getByText('Online orders · Configured not live')).toBeVisible();
    if (width < 768) {
      await expect(page.locator('[data-admin-mobile-nav]')).toBeHidden();
      await expect(page.getByRole('button', { name: 'User menu' })).toBeHidden();
    }
    await page.screenshot({ path: `test-results/restaurant-control-${width}.png`, fullPage: true });
    await expect(panel.getByLabel('Pause online delivery')).not.toBeChecked();
    await panel.getByLabel('Pause online delivery').click();
    await expect.poll(() => releaseWrites.length).toBe(1);
    expect(releaseWrites[0]).toMatchObject({
      type: 'shop.public-delivery-release.update',
      enabled: false,
      expectedVersion: 2,
    });
    expect(writes).toHaveLength(0);
    await expect(panel.getByLabel('Pause online delivery')).toBeChecked();
    await panel.getByText('Emergency online controls').click();
    await panel.getByLabel('Pause all online ordering').click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({
      type: 'shop.operational-state.update',
      temporaryClosed: false,
      onlineOrdersPaused: true,
      expectedSettingsVersion: 7,
    });
    await expect(panel.getByLabel('Pause all online ordering')).toBeChecked();
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await panel.getByLabel('Name', { exact: true }).fill('TUX Maadi Updated');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]).toMatchObject({
      type: 'shop.identity.update',
      publishRestaurant: true,
      latitude: 30,
      longitude: 31,
      expectedSettingsVersion: 8,
    });
    await expect(panel.getByText('TUX Maadi Updated')).toBeVisible();
    await panel.getByRole('button', { name: /Monday/ }).click();
    await expect(panel.getByLabel('Opens', { exact: true })).toHaveAttribute('step', '60');
    await expect(panel.getByLabel('Closes', { exact: true })).toHaveValue('01:00');
    await page.screenshot({
      path: `test-results/restaurant-edit-minute-hours-${width}.png`,
      fullPage: true,
    });
    await panel.getByLabel('Closes', { exact: true }).fill('02:00');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => writes.length).toBe(3);
    expect(writes[2]).toMatchObject({
      type: 'shop.weekly-hours.upsert',
      publishRestaurant: true,
      expectedSettingsVersion: 9,
      opensLocal: '12:00:50',
      closesLocal: '02:00',
      expectedRow: { opensLocal: '12:00:50', closesLocal: '01:00:56' },
    });
    await expect(panel.getByRole('button', { name: /Monday/ })).toContainText('12:00–02:00');
    await panel.getByRole('button', { name: 'Add', exact: true }).last().click();
    await panel.getByLabel('Date', { exact: true }).fill('2027-01-02');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => writes.length).toBe(4);
    expect(writes[3]).toMatchObject({
      type: 'shop.special-hours.upsert',
      publishRestaurant: true,
      closed: true,
      opensLocal: null,
      closesLocal: null,
      expectedSettingsVersion: 10,
    });
    await expect(panel.getByText('2027-01-02')).toBeVisible();
    expect(writes.some((c) => c.type === 'settings.publish')).toBe(false);
    if (width < 768) {
      await page.getByRole('link', { name: '← Back to home' }).click();
      await expect(menu).toBeVisible();
    }
    await menu.click();
    await page.getByRole('button', { name: 'My profile' }).click();
    await page.getByLabel('New PIN', { exact: true }).fill('781234');
    await page.getByLabel('Confirm new PIN').fill('781234');
    await page.getByRole('button', { name: 'Change PIN' }).click();
    await expect.poll(() => pinWrites.length).toBe(1);
    expect(pinWrites[0]).toEqual({ newPin: '781234' });
    await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
  });
}

test('create an overnight Sunday window with minutes and explicit day selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes } = await mockRestaurant(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage restaurant' }).click();
  const panel = page.getByRole('complementary', { name: 'Restaurant' });
  await panel.getByRole('button', { name: 'Add', exact: true }).first().click();
  const day = panel.getByRole('combobox', { name: 'Day', exact: true });
  await day.selectOption('1');
  await day.selectOption('0');
  await expect(day).toHaveValue('0');
  await panel.getByLabel('Opens', { exact: true }).fill('15:00');
  await panel.getByLabel('Closes', { exact: true }).fill('03:00');
  await expect(panel.getByLabel('Opens', { exact: true })).toHaveAttribute('step', '60');
  await page.screenshot({
    path: 'test-results/restaurant-add-overnight-hours-390.png',
    fullPage: true,
  });
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    type: 'shop.weekly-hours.upsert',
    serviceKind: 'OPEN',
    dayOfWeek: 0,
    opensLocal: '15:00',
    closesLocal: '03:00',
    active: true,
    hoursId: null,
    expectedRow: null,
    publishRestaurant: true,
  });
  await expect(panel.getByRole('button', { name: /Sunday/ })).toContainText(
    '15:00–03:00 (next day)',
  );
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockRestaurant(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage restaurant' }).click();
  await expect(page.getByRole('region', { name: 'Restaurant controls' })).toBeVisible();
  await captureAdminSequence(page, info, 'restaurant');
});

test('restaurant editor retains exact unsaved input after slow failed refresh and blocks stale save', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes } = await mockRestaurant(page);
  let failure = 0;
  let refreshRequests = 0;
  await page.route('**/api/admin/settings**', async (route) => {
    const request = route.request();
    const view = new URL(request.url()).searchParams.get('view');
    if (request.method() === 'GET' && view === 'restaurant' && failure) {
      refreshRequests++;
      await new Promise((r) => setTimeout(r, 1200));
      return route.fulfill({ status: failure, json: { error: 'fixture_refresh_error' } });
    }
    return route.fallback();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage restaurant' }).click();
  const panel = page.getByRole('complementary', { name: 'Restaurant' });
  await panel.getByRole('button', { name: /Monday/ }).click();
  const closes = panel.getByLabel('Closes', { exact: true });
  await closes.fill('02:00');
  failure = 503;
  await expect.poll(() => refreshRequests, { timeout: 25_000 }).toBeGreaterThanOrEqual(2);
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: info.outputPath('restaurant-failed-refresh.png') });
  await expect(closes).toBeVisible({ timeout: 1000 });
  await expect(closes).toHaveValue('02:00');
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect(writes).toEqual([]);
  failure = 0;
  await panel.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(closes).toHaveValue('02:00');
  // A forbidden refresh must hide sensitive cached data rather than preserve it.
  failure = 403;
  await expect(panel.getByText('Restaurant information unavailable.')).toBeVisible({
    timeout: 25_000,
  });
  await expect(closes).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('confirmed weekly settings write does not wait for unrelated release refresh or recheck session', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { writes } = await mockRestaurant(page);
  let started = false,
    releaseReads = 0,
    sessionReads = 0,
    settingsReads = 0;
  await page.route('**/api/admin/settings**', async (route) => {
    const req = route.request();
    const view = new URL(req.url()).searchParams.get('view');
    if (started && req.method() === 'GET') {
      if (view === 'public-delivery-release') {
        releaseReads++;
        await new Promise((r) => setTimeout(r, 3500));
      }
      if (view === 'restaurant') {
        settingsReads++;
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
    return route.fallback();
  });
  await page.route('**/api/admin/session', (route) => {
    if (started && route.request().method() === 'GET') sessionReads++;
    return route.fallback();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage restaurant' }).click();
  const panel = page.getByRole('complementary', { name: 'Restaurant' });
  await panel.getByRole('button', { name: /Monday/ }).click();
  await panel.getByLabel('Closes', { exact: true }).fill('02:00');
  started = true;
  const t = Date.now();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(panel.getByRole('status').filter({ hasText: /Saved/ })).toBeVisible({
    timeout: 1800,
  });
  const feedback = Date.now() - t;
  await page.screenshot({ path: info.outputPath('restaurant-confirmed-update-pending.png') });
  await expect(panel.getByRole('button', { name: /Monday/ })).toContainText('12:00–02:00', {
    timeout: 10_000,
  });
  console.log(
    'weekly confirmed feedback ms',
    feedback,
    'total settled ms',
    Date.now() - t,
    'release reads',
    releaseReads,
    'settings reads',
    settingsReads,
    'session reads',
    sessionReads,
  );
  expect(releaseReads).toBe(0);
  expect(sessionReads).toBe(0);
  expect(settingsReads).toBe(1);
});
