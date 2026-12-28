import { captureAdminSequence } from './adminViewportSequence';
import { expect, test, type Page } from '@playwright/test';
import type { AdminHomeSnapshot, AdminOfflineConflict } from '@tux/admin-contracts';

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
        ...(role === 'OWNER' && data.offlineConflicts === undefined
          ? { offlineConflicts: [] }
          : {}),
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
    await expect(sales.locator('h2 svg[aria-hidden=true]')).toHaveCount(1);
    await expect(sales.getByText('EGP 1,550.00')).toBeVisible();
    const payments = page.getByRole('region', { name: 'Payments' });
    await expect(payments.getByText('Cash', { exact: true })).toBeVisible();
    await expect(payments.getByText('InstaPay', { exact: true })).toBeVisible();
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
    if (viewport.width === 390) {
      const attention = page.getByRole('region', { name: 'Needs attention' });
      await expect(attention.getByText('3 categories', { exact: true })).toBeVisible();
      expect((await attention.boundingBox())!.y).toBeLessThan((await payments.boundingBox())!.y);
    }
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
  await mockHome(page, 'OWNER', {
    ...snapshot,
    day: { ...snapshot.day!, date: '2026-12-25', startedAt: '2026-12-25T13:00:00Z' },
  });
  await page.goto('/');
  await expect(page.getByText('Previous business day still open')).toBeVisible();
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
});
test('Home uses the same 06:00 Cairo cutoff as Operations for its overdue day warning', async ({
  page,
}) => {
  const late = {
    ...snapshot,
    today: '2026-12-28',
    day: { ...snapshot.day!, date: '2026-12-28', startedAt: '2026-12-28T00:46:03Z' },
    asOf: '2026-12-28T03:59:59Z',
  };
  await mockHome(page, 'OWNER', late);
  await page.goto('/');
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
  await expect(page.getByText('Previous business day still open')).toHaveCount(0);
  await page.route('**/api/admin/reports?*', (route) =>
    route.fulfill({ json: { ...late, asOf: '2026-12-28T04:00:00Z' } }),
  );
  await page.getByRole('button', { name: 'Refresh Home' }).click();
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

test('conflicting active restaurants fail closed instead of displaying the wrong restaurant', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const reads = await mockHome(page, 'OWNER', snapshot, true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Restaurant unavailable' })).toBeVisible();
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  expect(reads).toEqual([]);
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

const offlineConflict: AdminOfflineConflict = {
  id: 'ace00000-0000-4000-8000-000000000001',
  kind: 'STOCK_SHORTAGE',
  status: 'UNRESOLVED',
  orderId: 'ace00000-0000-4000-8000-000000000002',
  businessDayId: dayId,
  businessDayDate: '2026-12-25',
  displayOrderNo: 42,
  localRevision: 2,
  localStatus: 'DONE',
  canonicalStatus: null,
  totalMinor: 16500,
  detectedAt: '2026-12-26T14:00:00Z',
  dayClosed: true,
  availableDecisions: ['CONFIRM_LOCAL_SALE_FROM_COUNT'],
  reason: 'The original sale was not recorded after an offline stock discrepancy.',
  resolvedAt: null,
  inventoryRequirements: [
    {
      inventoryItemId: 'ace00000-0000-4000-8000-000000000003',
      itemName: 'Beef',
      unitLabel: 'kg',
      requiredMicros: 150000,
      candidates: [
        {
          movementId: 'ace00000-0000-4000-8000-000000000004',
          createdAt: '2026-12-26T13:00:00Z',
          remainingMicros: 200000,
          note: 'Verified physical count',
        },
      ],
    },
  ],
};
for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  test(`Owner reviews offline sale and attributes real count on ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const data = { ...snapshot, offlineConflicts: [offlineConflict] };
    const reads = await mockHome(page, 'OWNER', data);
    const requests: Record<string, unknown>[] = [];
    await page.route('**/api/admin/reports', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const input = route.request().postDataJSON() as Record<string, unknown>;
      requests.push(input);
      if (requests.length === 1)
        return route.fulfill({ status: 409, json: { error: 'count_allocation_conflict' } });
      data.offlineConflicts = [];
      return route.fulfill({ json: { ok: true, conflictId: offlineConflict.id } });
    });
    await page.goto('/');
    const row = page.getByRole('button', { name: /Offline conflicts awaiting review/ });
    await expect(row).toBeVisible();
    expect(reads).toEqual(['home']);
    await row.click();
    const detail = page.getByRole('region', { name: 'Conflict details' });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('Order #42');
    await expect(detail).toContainText('25 Dec 2026');
    await expect(detail).toContainText('Closed');
    await expect(detail).toContainText('Terminal outcome');
    await expect(detail).toContainText('Server outcome');
    await expect(detail).toContainText('EGP 165.00');
    await page.screenshot({ path: `test-results/offline-conflict-${viewport.width}-top.png` });

    await expect(detail.getByRole('radio', { name: /Confirm server record/ })).toHaveCount(0);
    await detail.getByRole('radio', { name: /Confirm sale using an existing stock count/ }).check();
    const quantity = detail.getByRole('textbox', { name: /Beef count .* quantity/ });
    await expect(quantity).toHaveValue('');
    await expect(detail.getByText('Verified physical count')).toBeVisible();
    await quantity.fill('0.149');
    await detail
      .getByRole('textbox', { name: /Resolution note/ })
      .fill('Verified tender and exact existing count.');
    await detail.getByRole('checkbox', { name: /I verified the physical sale/ }).check();
    await expect(detail.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    await quantity.fill('0.15');
    await detail.getByRole('checkbox', { name: /I verified the physical sale/ }).check();
    await expect(detail.getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await detail.getByRole('button', { name: 'Review and confirm' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/offline-conflict-${viewport.width}-actions.png` });
    await detail.getByRole('button', { name: 'Review and confirm' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm resolution' }).click();
    await expect(detail.getByRole('alert')).toContainText('already been attributed');
    await detail.getByRole('checkbox', { name: /I verified the physical sale/ }).check();
    await detail.getByRole('button', { name: 'Review and confirm' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm resolution' }).click();
    await expect(page.getByText('Resolution confirmed.')).toBeVisible();
    await expect(page.getByText('No offline conflicts awaiting review.')).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      view: 'resolve-offline-conflict',
      shopId,
      conflictId: offlineConflict.id,
      decision: 'CONFIRM_LOCAL_SALE_FROM_COUNT',
      expectedLocalRevision: 2,
      note: 'Verified tender and exact existing count.',
      countAllocations: [
        {
          movementId: offlineConflict.inventoryRequirements[0]!.candidates[0]!.movementId,
          quantityMicros: 150000,
        },
      ],
    });
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0]).not.toHaveProperty('totalMinor');
    if (viewport.width === 390) await page.getByRole('link', { name: /Back to home/i }).click();
    else await page.getByRole('button', { name: /Close offline conflicts/i }).click();
    await expect(row).toHaveCount(0);
  });
}
test('Awaiting evidence and nonowners see no resolution actions', async ({ page }) => {
  await mockHome(page, 'OWNER', {
    ...snapshot,
    offlineConflicts: [{ ...offlineConflict, status: 'AWAITING_EVIDENCE', availableDecisions: [] }],
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Offline conflicts awaiting review/ }).click();
  await expect(page.getByText(/Waiting for the terminal's original outcome/)).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
});
test('Manager does not see owner-only offline conflict even in malformed fixture', async ({
  page,
}) => {
  await mockHome(page, 'MANAGER', { ...snapshot, offlineConflicts: [offlineConflict] });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Needs attention' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Offline conflicts awaiting review/ })).toHaveCount(
    0,
  );
});
test('Changed terminal revision requires renewed owner evidence confirmation in dark mobile view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const data = {
    ...snapshot,
    offlineConflicts: [
      {
        ...offlineConflict,
        kind: 'LIFECYCLE_CONFLICT' as const,
        availableDecisions: ['CONFIRM_CANONICAL' as const],
        inventoryRequirements: [],
        canonicalStatus: 'CANCELLED',
      },
    ],
  };
  await mockHome(page, 'OWNER', data);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/admin/reports', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests.push(route.request().postDataJSON() as Record<string, unknown>);
    if (requests.length === 1) {
      data.offlineConflicts = [
        { ...data.offlineConflicts[0]!, localRevision: 3, localStatus: 'RETURNED' },
      ];
      return route.fulfill({ status: 409, json: { error: 'evidence_changed' } });
    }
    data.offlineConflicts = [];
    return route.fulfill({ json: { ok: true, conflictId: offlineConflict.id } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Offline conflicts awaiting review/ }).click();
  const detail = page.getByRole('region', { name: 'Conflict details' });
  await detail.getByRole('radio', { name: /Confirm server record/ }).check();
  await detail
    .getByRole('textbox', { name: /Resolution note/ })
    .fill('Verified actual restaurant outcome.');
  await detail.getByRole('checkbox', { name: /I verified that the canonical outcome/ }).check();
  await detail.getByRole('button', { name: 'Review and confirm' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(detail.getByRole('alert')).toContainText('New terminal evidence');
  await expect(detail.getByText('Returned', { exact: true })).toBeVisible();
  await expect(
    detail.getByRole('checkbox', { name: /I verified that the canonical outcome/ }),
  ).not.toBeChecked();
  await expect(detail.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await expect(detail.getByRole('textbox', { name: /Resolution note/ })).toHaveValue(
    'Verified actual restaurant outcome.',
  );
  await page.screenshot({ path: 'test-results/offline-conflict-390-dark.png' });
  await detail.getByRole('checkbox', { name: /I verified that the canonical outcome/ }).check();
  await detail.getByRole('button', { name: 'Review and confirm' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(page.getByText('Resolution confirmed.')).toBeVisible();
  expect(requests[0]).toMatchObject({ expectedLocalRevision: 2, countAllocations: [] });
  expect(requests[1]).toMatchObject({ expectedLocalRevision: 3, countAllocations: [] });
  expect(requests[0]?.['commandId']).not.toEqual(requests[1]?.['commandId']);
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockHome(page);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Sales today' })).toBeVisible();
  await captureAdminSequence(page, info, 'home');
});

for (const [width, height] of [
  [320, 640],
  [360, 740],
  [375, 812],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1024, 768],
  [1280, 800],
  [1440, 900],
] as const) {
  test('refinement Home matrix ' + width, async ({ page }, info) => {
    const theme = width % 3 === 0 ? 'light' : 'dark';
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await mockHome(page);
    await page.goto('/');
    const attention = page.getByRole('region', { name: 'Needs attention' });
    const payments = page.getByRole('region', { name: 'Payments' });
    await expect(attention.getByText('3 categories', { exact: true })).toBeVisible();
    if (width <= 768)
      expect((await attention.boundingBox())!.y).toBeLessThan((await payments.boundingBox())!.y);
    await captureAdminSequence(page, info, 'home-' + theme);
    await attention.getByRole('link', { name: /Low stock/ }).click();
    await expect(page).toHaveURL(/\/inventory\?stock=low/);
  });
}
test('refinement Home large exact money and names do not split digits', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await mockHome(page, 'OWNER', {
    ...snapshot,
    netSalesMinor: 9007199254740991,
    paymentMethods: [
      {
        ...snapshot.paymentMethods![0]!,
        label: 'Arabic long method طريقة دفع طويلة للغاية',
        netMinor: 9007199254740991,
      },
    ],
    staff: [
      { id: 'sample', name: 'Very long employee name أحمد محمد عبدالله', startedAt: snapshot.asOf },
    ],
  });
  await page.goto('/');
  await page.evaluate(() => (document.documentElement.style.fontSize = '125%'));
  const value = page.locator('.tux-home-fact--primary>strong');
  await expect(value).toHaveText('EGP 90,071,992,547,409.91');
  const lines = await value.evaluate((node) => {
    const text = node.firstChild!;
    const range = new Range();
    range.setStart(text, 4);
    range.setEnd(text, text.textContent!.length);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
  await captureAdminSequence(page, info, 'home-large-text-dark');
});

test('foreground revision probe refreshes real Home values before legacy polling, unchanged scopes stay quiet', async ({
  page,
}) => {
  const data = structuredClone(snapshot);
  const reads = await mockHome(page, 'OWNER', data);
  let flags = {
    configuration: '0',
    orders: '0',
    inventory: '0',
    purchasing: '0',
    finance: '0',
    staff: '0',
    customers: '0',
    whatsapp: '0',
  };
  let probes = 0;
  await page.route(/\/api\/admin\/session\?revisions=1$/, (route) => {
    probes++;
    return route.fulfill({ json: { shopId, scopes: flags } });
  });
  await page.goto('/');
  const sales = page.getByRole('region', { name: 'Sales today' });
  await expect(sales.getByText('EGP 1,550.00')).toBeVisible();
  await expect.poll(() => probes, { timeout: 7_000 }).toBeGreaterThanOrEqual(2);
  const previous = reads.length;
  const before = probes;
  await expect.poll(() => probes, { timeout: 7_000 }).toBeGreaterThan(before);
  expect(reads.length).toBe(previous);
  Object.assign(data, { netSalesMinor: 166600 });
  flags = { ...flags, orders: '1' };
  await expect(sales.getByText('EGP 1,666.00')).toBeVisible({ timeout: 7_000 });
  expect(reads.length).toBe(previous + 1);
});
