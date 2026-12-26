import { expect, test, type Page } from '@playwright/test';
import type { AdminHomeSnapshot } from '@tux/admin-contracts';

const shopId = '11111111-1111-4111-8111-111111111111';
const employeeId = '22222222-2222-4222-8222-222222222222';
const dayId = '33333333-3333-4333-8333-333333333333';
const otherShop = '44444444-4444-4444-8444-444444444444';
const cashId = '55555555-5555-4555-8555-555555555555';
const today = '2026-12-26';
const snapshot: AdminHomeSnapshot = {
  ok: true,
  shopId,
  today,
  asOf: '2026-12-26T18:35:00Z',
  day: { id: dayId, status: 'OPEN', date: today, startedAt: '2026-12-26T08:00:00Z' },
  netSalesMinor: 155000,
  paidOrderCount: 12,
  activeOrderCount: 3,
  paymentMethods: [
    {
      id: cashId,
      label: 'Cash',
      logicType: 'CASH',
      orderCount: 8,
      allocatedMinor: 95000,
      refundMinor: 5000,
      netMinor: 90000,
    },
    {
      id: '66666666-6666-4666-8666-666666666666',
      label: 'InstaPay',
      logicType: 'DIGITAL',
      orderCount: 5,
      allocatedMinor: 65000,
      refundMinor: 0,
      netMinor: 65000,
    },
  ],
  lowStockCount: 2,
  outOfStockCount: 1,
  pendingOnlineCount: 1,
  staff: [
    {
      id: '77777777-7777-4777-8777-777777777777',
      name: 'Hassan',
      startedAt: '2026-12-26T09:00:00Z',
    },
    {
      id: '88888888-8888-4888-8888-888888888888',
      name: 'Warda',
      startedAt: '2026-12-26T09:00:00Z',
    },
  ],
};
async function mockHome(
  page: Page,
  role: 'OWNER' | 'MANAGER' = 'OWNER',
  data: AdminHomeSnapshot = snapshot,
  multiple = false,
) {
  const reads: string[] = [];
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      json: {
        principal: {
          businessId: '99999999-9999-4999-8999-999999999999',
          employeeId,
          role,
          shopIds: multiple ? [shopId, otherShop] : [shopId],
          shopSummaries: [
            { id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false },
            ...(multiple
              ? [
                  {
                    id: otherShop,
                    name: 'TUX Riverside Long Shop Name',
                    active: true,
                    temporaryClosed: true,
                  },
                ]
              : []),
          ],
          permissions: [
            'orders.view',
            'catalog.view',
            'inventory.view',
            'customers.view',
            'purchasing.view',
            'staff.view',
            'delivery.view',
            'reports.view',
            ...(role === 'OWNER' ? ['finance.view', 'settings.manage'] : []),
          ],
        },
        csrfToken: 'f'.repeat(64),
      },
    }),
  );
  await page.route('**/api/admin/reports?*', (route) => {
    const url = new URL(route.request().url());
    const view = url.searchParams.get('view') ?? 'legacy';
    reads.push(view);
    return route.fulfill({
      json: {
        ...data,
        shopId: url.searchParams.get('shopId') ?? shopId,
        ...(url.searchParams.get('shopId') === otherShop
          ? { netSalesMinor: 123000, staff: [] }
          : {}),
        ...(role === 'MANAGER'
          ? { netSalesMinor: null, paidOrderCount: null, paymentMethods: null }
          : {}),
      },
    });
  });
  return reads;
}
for (const viewport of [
  { width: 320, height: 720 },
  { width: 375, height: 844 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test(`Simple Home ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const reads = await mockHome(page);
    await page.goto('/');
    const sales = page.getByRole('region', { name: 'Sales today' });
    await expect(sales).toBeVisible();
    await expect(sales.getByText('EGP 1,550.00')).toBeVisible();
    await expect(sales.getByText('Cash', { exact: true })).toBeVisible();
    await expect(sales.getByText('InstaPay', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Needs attention' })).toContainText('Low stock');
    await expect(page.getByRole('region', { name: 'Restaurant' })).toContainText('Hassan');
    await expect(page.getByRole('button', { name: 'Manage restaurant' })).toBeVisible();
    for (const text of [
      'Shop targets',
      'Daily Owner Summary',
      'Continue working',
      'Estimated operating profit',
      'Seven-day view',
      'Top products',
      'POS vs online',
    ])
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    expect(reads).toEqual(['home']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    if (viewport.width === 390)
      expect((await sales.getByText('InstaPay', { exact: true }).boundingBox())!.y).toBeLessThan(
        740,
      );
    await page.screenshot({
      path: `test-results/simple-home-${viewport.width}-light.png`,
      fullPage: true,
    });
  });
}
test('Home exact day and payment links, online and inventory filters', async ({ page }) => {
  await mockHome(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Net sales/ })).toHaveAttribute(
    'href',
    `/finance/reconciliation?businessDayId=${dayId}&date=${today}`,
  );
  await expect(page.getByRole('link', { name: /Cash/ })).toHaveAttribute(
    'href',
    `/finance/reconciliation?businessDayId=${dayId}&date=${today}&paymentMethodId=${cashId}`,
  );
  await expect(page.getByRole('link', { name: /Active orders/ })).toHaveAttribute(
    'href',
    '/orders?status=ACTIVE&period=all',
  );
  await expect(page.getByRole('link', { name: /Low stock/ })).toHaveAttribute(
    'href',
    '/inventory?stock=low',
  );
  await expect(page.getByRole('link', { name: /Out of stock/ })).toHaveAttribute(
    'href',
    '/inventory?stock=out',
  );
  await expect(page.getByRole('link', { name: /Online orders/ })).toHaveAttribute(
    'href',
    '/orders?view=online-requests&status=PENDING',
  );
});
test('restricted manager never gets finance or restaurant mutation controls', async ({ page }) => {
  await mockHome(page, 'MANAGER');
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Sales today' })).toBeVisible();
  await expect(page.getByText('Active orders', { exact: true })).toBeVisible();
  await expect(page.getByText('Net sales', { exact: true })).toHaveCount(0);
  await expect(page.getByText('InstaPay', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manage restaurant' })).toHaveCount(0);
});
test('real zero and no business day, no fake payment data or alerts', async ({ page }) => {
  await mockHome(page, 'OWNER', {
    ...snapshot,
    day: null,
    netSalesMinor: 0,
    paidOrderCount: 0,
    activeOrderCount: 0,
    paymentMethods: [],
    lowStockCount: 0,
    outOfStockCount: 0,
    pendingOnlineCount: 0,
    staff: [],
  });
  await page.goto('/');
  await expect(page.getByText('No business day open today')).toBeVisible();
  await expect(page.getByText('EGP 0.00')).toBeVisible();
  await expect(page.getByText('All clear')).toBeVisible();
  await expect(page.getByText('No staff clocked in')).toBeVisible();
});
test('overdue open day is clearly dated and not mislabeled closed', async ({ page }) => {
  await mockHome(page, 'OWNER', { ...snapshot, day: { ...snapshot.day!, date: '2026-12-25' } });
  await page.goto('/');
  await expect(page.getByText('Previous business day still open')).toBeVisible();
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
});
test('safe unavailable and retry, restaurant controls remain reachable', async ({ page }) => {
  await mockHome(page);
  let fail = true;
  await page.route('**/api/admin/reports?*', (route) =>
    fail ? route.fulfill({ status: 503, json: { error: 'unavailable' } }) : route.fallback(),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Home data is unavailable');
  await expect(page.getByText('EGP 1,550.00')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manage restaurant' })).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('EGP 1,550.00')).toBeVisible();
});
test('live refresh uses only Home aggregate and stale status remains honest', async ({ page }) => {
  await mockHome(page);
  await page.clock.install();
  let changed = false;
  await page.route('**/api/admin/reports?*', (route) =>
    route.fulfill({ json: { ...snapshot, pendingOnlineCount: changed ? 4 : 1 } }),
  );
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Online orders/ })).toContainText('1');
  changed = true;
  await page.clock.fastForward(21000);
  await expect(page.getByRole('link', { name: /Online orders/ })).toContainText('4');
});
test('dark phone and browser zoom preserve compact layout', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await mockHome(page);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Sales today' })).toBeVisible();
  await page.screenshot({ path: 'test-results/simple-home-390-dark.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('multi-shop scope cannot display the wrong restaurant and mobile More remains reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const reads = await mockHome(page, 'OWNER', snapshot, true);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Sales today' })).toBeVisible();
  await page.locator('.shop-switcher select').selectOption(otherShop);
  await expect.poll(() => reads.length).toBe(2);
  await expect(page.getByText('EGP 1,230.00')).toBeVisible();
  await expect(page.getByText('EGP 1,550.00')).toHaveCount(0);
  await page.locator('[data-admin-mobile-nav]').getByRole('link', { name: 'More' }).click();
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible();
});
test('slow load is stable and real empty stock thresholds are not called all clear', async ({
  page,
}) => {
  await mockHome(page, 'OWNER', {
    ...snapshot,
    lowStockCount: null,
    outOfStockCount: null,
    pendingOnlineCount: 0,
  });
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/api/admin/reports?*', async (route) => {
    await held;
    await route.fallback();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Loading Home' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Manage restaurant' })).toBeVisible();
  await page.screenshot({ path: 'test-results/simple-home-390-loading.png', fullPage: true });
  release();
  await expect(page.getByText('Some alert counts are unavailable.')).toBeVisible();
  await expect(page.getByText('All clear', { exact: true })).toHaveCount(0);
});

test('failed refresh keeps previously confirmed figures and labels them stale', async ({
  page,
}) => {
  await mockHome(page);
  let fail = false;
  await page.route('**/api/admin/reports?*', (route) =>
    fail ? route.fulfill({ status: 503, json: { error: 'unavailable' } }) : route.fallback(),
  );
  await page.goto('/');
  await expect(page.getByText('EGP 1,550.00')).toBeVisible();
  fail = true;
  await page.getByRole('button', { name: 'Refresh Home' }).click();
  await expect(page.getByText('Could not refresh. Showing last confirmed data.')).toBeVisible();
  await expect(page.getByText('EGP 1,550.00')).toBeVisible();
  await expect(page.getByText(/Update failed · last known/)).toBeVisible();
});
