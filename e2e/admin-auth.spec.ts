import { expect, test } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS, ADMIN_VIEWPORTS } from './adminViewports';

const staffSession = {
  principal: {
    employeeId: 'staff-e2e',
    businessId: 'business-e2e',
    role: 'STAFF',
    permissions: ['orders.view'],
    shopIds: ['shop-a'],
  },
  csrfToken: 'b'.repeat(64),
};

const ownerSession = {
  principal: {
    employeeId: 'owner-e2e',
    businessId: 'business-e2e',
    role: 'OWNER',
    permissions: ['orders.view', 'catalog.view', 'inventory.view', 'customers.view'],
    shopIds: ['shop-a', 'shop-b'],
  },
  csrfToken: 'c'.repeat(64),
};

for (const viewport of [...ADMIN_CORE_VIEWPORTS, ADMIN_VIEWPORTS.smallPhone]) {
  test(`keeps PIN login usable without overflow on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('**/api/admin/session', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'session_required' }),
      });
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'PIN' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });
}

test('requires PIN login and preserves staff shop isolation', async ({ page }) => {
  let authenticated = false;
  let submittedPin = '';

  await page.route('**/api/admin/session', async (route) => {
    if (!authenticated) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'session_required' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(staffSession),
    });
  });
  await page.route('**/api/admin/login', async (route) => {
    expect(route.request().method()).toBe('POST');
    const body = route.request().postDataJSON() as { pin?: string };
    submittedPin = body.pin ?? '';
    authenticated = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(staffSession),
    });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
  const pin = page.getByRole('textbox', { name: 'PIN' });
  await expect(pin).toHaveAttribute('type', 'password');
  await expect(pin).toHaveAttribute('autocomplete', 'off');
  await pin.fill('2468');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  expect(submittedPin).toBe('2468');
  await expect(page.getByLabel('Shop')).toHaveCount(0);
  const desktopNav = page.locator('[data-admin-desktop-nav]');
  await expect(desktopNav.getByText('Orders')).toBeVisible();
  await expect(desktopNav.getByText('Catalog')).toHaveCount(0);
  await expect(desktopNav.getByText('Inventory')).toHaveCount(0);

  await page.goto('/catalog/products');
  await expect(page.getByRole('heading', { name: 'Not available' })).toBeVisible();
});

test('fails closed when two active restaurants are returned', async ({ page }) => {
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ownerSession),
    });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Restaurant unavailable' })).toBeVisible();
  await expect(page.getByLabel('Shop')).toHaveCount(0);
});

test('archived owner branches remain historically authorized but are excluded from normal shop switching', async ({
  page,
}) => {
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      json: {
        ...ownerSession,
        principal: {
          ...ownerSession.principal,
          shopIds: ['archived-a', 'maadi', 'archived-b'],
          shopSummaries: [
            { id: 'archived-a', name: 'Old branch A', active: false, temporaryClosed: false },
            { id: 'maadi', name: 'TUX Maadi', active: true, temporaryClosed: false },
            { id: 'archived-b', name: 'Old branch B', active: false, temporaryClosed: true },
            { id: 'foreign', name: 'Foreign branch', active: true, temporaryClosed: false },
          ],
        },
      },
    }),
  );
  await page.goto('/');
  await expect(page.getByLabel('Shop')).toHaveCount(0);
  // The simplified one-shop Home intentionally does not repeat the branch name.
  // Prove the actual routed order query uses the remaining authorized shop.
  const reads: string[] = [];
  await page.route('**/api/admin/orders?*', (route) => {
    reads.push(new URL(route.request().url()).searchParams.get('shopId') ?? '');
    return route.fulfill({ status: 403, json: { error: 'test_fixture' } });
  });
  await page.goto('/orders');
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  expect([...new Set(reads)]).toEqual(['maadi']);
  await expect(page.getByText('Old branch A')).toHaveCount(0);
  await expect(page.getByText('All Shops', { exact: true })).toHaveCount(0);
});

test('revoked background session clears authenticated screen without manual refresh', async ({
  page,
}) => {
  let revoked = false;
  await page.route('**/api/admin/session', (route) => route.fulfill({ json: staffSession }));
  await page.route('**/api/admin/session?revisions=1', (route) =>
    route.fulfill({
      status: revoked ? 401 : 503,
      json: { error: revoked ? 'session_expired' : 'temporary_unavailable' },
    }),
  );
  await page.route('**/api/admin/session?realtime=1', (route) =>
    route.fulfill({ status: 503, json: { error: 'realtime_unavailable' } }),
  );
  await page.goto('/orders');
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
  revoked = true;
  await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toHaveCount(0);
});

test('expired logout succeeds locally instead of preserving authenticated screen', async ({
  page,
}) => {
  await page.route('**/api/admin/session', (route) => route.fulfill({ json: staffSession }));
  await page.route('**/api/admin/logout', (route) =>
    route.fulfill({ status: 401, json: { error: 'session_required' } }),
  );
  await page.goto('/orders');
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'User menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
  await expect(page.getByText('Sign-out could not complete. Reconnect and try again.')).toHaveCount(
    0,
  );
});
