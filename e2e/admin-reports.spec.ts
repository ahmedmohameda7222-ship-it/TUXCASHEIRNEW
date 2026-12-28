import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import { expect, test, type Page } from '@playwright/test';
const shopId = '11111111-1111-4111-8111-111111111111',
  csrfToken = 'r'.repeat(64),
  recordId = '44444444-4444-4444-8444-444444444444';
const session = {
  principal: {
    employeeId: '22222222-2222-4222-8222-222222222222',
    businessId: '33333333-3333-4333-8333-333333333333',
    role: 'OWNER',
    permissions: [
      'reports.view',
      'orders.view',
      'catalog.view',
      'inventory.view',
      'finance.view',
      'purchasing.view',
    ],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken,
};
const group = (key: string, label: string, netSalesMinor: number, paidOrderCount: number) => ({
  key,
  label,
  netSalesMinor,
  paidOrderCount,
});
export async function mockReports(
  page: Page,
  opts: { failFirst?: boolean; empty?: boolean; missingCost?: boolean } = {},
) {
  const queries: URLSearchParams[] = [];
  const commands: Record<string, unknown>[] = [];
  let failure = opts.failFirst ? 2 : 0;
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({ status: 200, json: session }),
  );
  await page.route('**/api/admin/reports**', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.searchParams;
    if (req.method() === 'POST') {
      expect(req.headers()['x-tux-admin-csrf']).toBe(csrfToken);
      commands.push(req.postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' });
      return;
    }
    expect(p.get('shopId')).toBe(shopId);
    queries.push(p);
    const area = p.get('area') ?? 'sales',
      fromDate = p.get('from') ?? '',
      toDate = p.get('to') ?? '',
      range = { shopId, fromDate, toDate, ok: true, area };
    if (failure) {
      failure -= 1;
      await route.fulfill({ status: 500, json: { error: 'unavailable' } });
      return;
    }
    if (p.get('view') === 'simple-orders') {
      const type = p.get('groupType'),
        key = p.get('groupKey');
      const rows = [
        {
          orderId: recordId,
          orderNo: 42,
          occurredAt: toDate + 'T10:00:00Z',
          netMinor: 40000,
          status: 'COMPLETED',
          hour: '12',
          fulfillment: 'TAKE_AWAY',
          source: 'POS',
        },
        {
          orderId: '55555555-5555-4555-8555-555555555555',
          orderNo: 43,
          occurredAt: toDate + 'T11:00:00Z',
          netMinor: 60000,
          status: 'COMPLETED',
          hour: '13',
          fulfillment: 'DELIVERY',
          source: 'ONLINE',
        },
      ].filter(
        (r) =>
          type === 'all' ||
          type === 'daily' ||
          (type === 'hourly' && r.hour === key) ||
          (type === 'fulfillment' && r.fulfillment === key) ||
          (type === 'sources' && r.source === key),
      );
      await route.fulfill({
        status: 200,
        json: { ok: true, totalCount: rows.length, orders: rows },
      });
      return;
    }
    expect(p.get('view')).toBe('simple');
    const sales = opts.empty
      ? {
          netSalesMinor: 0,
          paidOrderCount: 0,
          totalOrderCount: 0,
          averageOrderMinor: null,
          daily: [],
          hourly: [],
          fulfillment: [],
          sources: [],
        }
      : {
          netSalesMinor: 100000,
          paidOrderCount: 2,
          totalOrderCount: 3,
          averageOrderMinor: 50000,
          daily: [group(toDate, toDate, 100000, 2)],
          hourly: [group('12', '12:00', 40000, 1), group('13', '13:00', 60000, 1)],
          fulfillment: [
            group('TAKE_AWAY', 'Takeaway', 40000, 1),
            group('DELIVERY', 'Delivery', 60000, 1),
          ],
          sources: [group('POS', 'Counter', 40000, 1), group('ONLINE', 'Online', 60000, 1)],
        };
    const products = {
      revenueMinor: 100000,
      unitsSold: 8,
      rows: [
        {
          productId: recordId,
          name: 'TUX Double',
          category: 'Burgers',
          unitsSold: 3,
          revenueMinor: 60000,
        },
        {
          productId: '66666666-6666-4666-8666-666666666666',
          name: 'Fries',
          category: 'Sides',
          unitsSold: 5,
          revenueMinor: 40000,
        },
      ],
    };
    const profit = {
      netSalesMinor: 100000,
      cogsMinor: opts.missingCost ? null : 35000,
      grossProfitMinor: opts.missingCost ? null : 65000,
      salariesPaidMinor: 10000,
      wasteCostMinor: 2000,
      otherExpensesMinor: 5000,
      operatingProfitMinor: opts.missingCost ? null : 48000,
      missingCostCount: opts.missingCost ? 1 : 0,
      expenseBreakdown: [
        { label: 'Cleaning', amountMinor: 3000 },
        { label: 'Utilities', amountMinor: 2000 },
        { label: 'Employee salaries', amountMinor: 10000 },
      ],
    };
    const inventory = {
      consumedCostMinor: 35000,
      purchaseValueMinor: 48000,
      wasteCostMinor: 2000,
      missingCostCount: 0,
      rows: [
        {
          inventoryItemId: recordId,
          name: 'Beef patties',
          unit: 'kg',
          usedMicros: 2250000,
          consumedCostMinor: 30000,
          purchasedMicros: 3000000,
          purchaseValueMinor: 45000,
          wasteMicros: 100000,
          wasteCostMinor: 1500,
          previousPriceMinor: 14500,
          latestPriceMinor: 15000,
        },
        {
          inventoryItemId: '77777777-7777-4777-8777-777777777777',
          name: 'Burger buns',
          unit: 'piece',
          usedMicros: 10000000,
          consumedCostMinor: 5000,
          purchasedMicros: 6000000,
          purchaseValueMinor: 3000,
          wasteMicros: 1000000,
          wasteCostMinor: 500,
          previousPriceMinor: 500,
          latestPriceMinor: 500,
        },
      ],
    };
    await route.fulfill({
      status: 200,
      json: {
        ...range,
        ...(area === 'sales'
          ? sales
          : area === 'products'
            ? products
            : area === 'profit'
              ? profit
              : inventory),
      },
    });
  });
  return { queries, commands };
}
test('four reports and Cairo Sunday calendar presets request canonical contract; invalid custom is blocked', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-23T12:00:00Z'));
  const f = await mockReports(page);
  await page.goto('/reports');
  const nav = page.getByRole('navigation', { name: 'Reports sections' });
  await expect(nav.getByRole('button')).toHaveCount(4);
  await expect(page.getByText('EGP 1,000.00', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect
    .poll(() => f.queries.some((q) => q.get('view') === 'simple' && q.get('from') !== q.get('to')))
    .toBe(true);
  const last = f.queries.at(-1)!;
  expect(new Date(last.get('from') + 'T00:00:00Z').getUTCDay()).toBe(0);
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await page.getByLabel('From', { exact: true }).fill('2026-12-27');
  await page.getByLabel('To', { exact: true }).fill('2026-12-26');
  await expect(page.getByRole('alert')).toContainText('valid date range');
  await expect(page.getByRole('button', { name: 'Download report PDF' })).toBeDisabled();
  await page.getByLabel('From', { exact: true }).fill('2026-12-01');
  await expect(page.getByText('EGP 1,000.00', { exact: true }).first()).toBeVisible();
  await nav.getByRole('button', { name: 'Product Performance' }).click();
  await expect(page.getByRole('heading', { name: 'Product ranking' })).toBeVisible();
  await page.getByLabel('Category').selectOption('Sides');
  await expect(page.getByText('TUX Double')).toBeHidden();
  await expect(page.getByText('Fries')).toBeVisible();
  await nav.getByRole('button', { name: 'Profit & Costs' }).click();
  await expect(page.getByText('Estimated operating profit', { exact: true })).toBeVisible();
  await nav.getByRole('button', { name: 'Inventory & Purchasing' }).click();
  await expect(page.getByText('Beef patties')).toBeVisible();
  await expect(page.getByText('2.25 kg')).toBeVisible();
  await expect(page.getByText('10 pcs', { exact: true })).toBeVisible();
  expect(f.queries.filter((q) => q.get('view') === 'configuration')).toHaveLength(0);
});
test('single PDF download posts exact report area date and CSRF', async ({ page }) => {
  const f = await mockReports(page);
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Profit & Costs' }).click();
  await expect(page.getByText('Estimated operating profit', { exact: true })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download report PDF' }).click();
  expect((await downloaded).suggestedFilename()).toMatch(/^tux-profit-.*\.pdf$/);
  expect(f.commands).toHaveLength(1);
  const q = [...f.queries].reverse().find((q) => q.get('area') === 'profit')!;
  expect(f.commands[0]).toEqual({
    view: 'simple-pdf',
    shopId,
    area: 'profit',
    fromDate: q.get('from'),
    toDate: q.get('to'),
  });
});
test('report error retry and missing profit are truthful', async ({ page }) => {
  await mockReports(page, { failFirst: true, missingCost: true });
  await page.goto('/reports');
  await expect(page.getByText('Report unavailable', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download report PDF' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('EGP 1,000.00', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Profit & Costs' }).click();
  await expect(page.getByText(/incomplete costs/)).toBeVisible();
  await expect(page.getByText('Unavailable', { exact: true }).first()).toBeVisible();
});
test('empty sales renders explicit empty charts and no fake order count', async ({ page }) => {
  await mockReports(page, { empty: true });
  await page.goto('/reports');
  await expect(page.getByText('No activity for the period.').first()).toBeVisible();
  await expect(page.getByText('EGP 0.00', { exact: true })).toBeVisible();
});
const widths = [
  ...premiumVisualViewports([
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]),
  { width: 430, height: 932 },
];
for (const vp of widths)
  test(`Reports rendered ${vp.width}x${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    await mockReports(page);
    await page.goto('/reports');
    for (const [tab, heading, scene] of [
      ['Sales', 'Daily sales', 'reports'],
      ['Product Performance', 'Product ranking', 'reports-products'],
      ['Profit & Costs', 'Income and costs', 'reports-profit'],
      ['Inventory & Purchasing', 'Inventory and purchases by item', 'reports-inventory'],
    ] as const) {
      await page
        .getByRole('navigation', { name: 'Reports sections' })
        .getByRole('button', { name: tab, exact: true })
        .click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await capturePremiumScreenshot(page, scene);
    }
  });
test('sales group and product/inventory drill-ins keep exact canonical links and hide mobile parent controls', async ({
  page,
}) => {
  const f = await mockReports(page);
  await page.setViewportSize({ width: 430, height: 932 });
  await page.goto('/reports');
  await page
    .getByRole('region', { name: 'Order sources' })
    .getByRole('button', { name: /Online EGP/ })
    .click();
  await expect(page.getByRole('link', { name: /Order #43/ })).toHaveAttribute(
    'href',
    '/orders/55555555-5555-4555-8555-555555555555',
  );
  await expect(page.getByRole('link', { name: /Order #42/ })).toHaveCount(0);
  expect(f.queries.at(-1)?.get('groupType')).toBe('sources');
  expect(f.queries.at(-1)?.get('groupKey')).toBe('ONLINE');
  await expect(page.getByRole('navigation', { name: 'Reports sections' })).toBeHidden();
  await expect(page.locator('.admin-mobile-tabs')).toBeHidden();
  await capturePremiumScreenshot(page, 'reports-sales-detail');
  await page.getByRole('link', { name: /Back to reports/ }).click();
  await page.getByRole('button', { name: 'Product Performance' }).click();
  await page.getByRole('button', { name: /TUX Double/ }).click();
  await expect(page.getByRole('link', { name: 'Open product' })).toHaveAttribute(
    'href',
    '/catalog/products/' + recordId,
  );
  await capturePremiumScreenshot(page, 'reports-product-detail');
  await page.getByRole('link', { name: /Back to reports/ }).click();
  await page.getByRole('button', { name: 'Inventory & Purchasing' }).click();
  await page.getByRole('button', { name: /Beef patties/ }).click();
  await expect(page.getByRole('link', { name: 'Open inventory item' })).toHaveAttribute(
    'href',
    '/inventory/' + recordId,
  );
  await expect(page.getByText(/Latest unit price/)).toBeVisible();
  await capturePremiumScreenshot(page, 'reports-inventory-detail');
});

test('selected category export passes exact category to server, then all categories omits it', async ({
  page,
}) => {
  const f = await mockReports(page);
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Product Performance' }).click();
  await page.getByLabel('Category').selectOption('Sides');
  await expect(page.getByText('EGP 400.00', { exact: true }).first()).toBeVisible();
  let download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download report PDF' }).click();
  await download;
  expect(f.commands[0]).toMatchObject({ view: 'simple-pdf', area: 'products', category: 'Sides' });
  await page.getByLabel('Category').selectOption('__all__');
  download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download report PDF' }).click();
  await download;
  expect(f.commands[1]).not.toHaveProperty('category');
});

test('Cairo Sunday week-to-date is legitimately a single date', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-26T22:30:00Z')); // Sunday 00:30 Cairo
  const f = await mockReports(page);
  await page.goto('/reports');
  await expect(page.getByText('EGP 1,000.00', { exact: true }).first()).toBeVisible();
  const week = page.getByRole('button', { name: 'Week', exact: true });
  await week.click();
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  const reportQueries = f.queries.filter((q) => q.get('view') === 'simple');
  expect(reportQueries.at(-1)?.get('from')).toBe('2026-12-27');
  expect(reportQueries.at(-1)?.get('to')).toBe('2026-12-27');
});

test('visual recovery: report date presets reflow at 200% root text', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await mockReports(page);
  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Daily sales', exact: true })).toBeVisible();
  await page.addStyleTag({ content: 'html {font-size:200% !important}' });
  const result = await page.locator('.tux-report-presets').evaluate((el) => {
    const nodes = [...el.querySelectorAll('button')],
      overlaps = nodes.flatMap((n, i) =>
        nodes.slice(i + 1).filter((o) => {
          const a = n.getBoundingClientRect(),
            b = o.getBoundingClientRect();
          return (
            a.left < b.right - 1 &&
            a.right > b.left + 1 &&
            a.top < b.bottom - 1 &&
            a.bottom > b.top + 1
          );
        }),
      );
    return {
      overlaps: overlaps.length,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(result).toEqual({ overlaps: 0, overflow: 0 });
  await page.screenshot({ path: info.outputPath('report-presets-large-text.png') });
});

test('modern ON receipt is named ON across sales drilldown, not internal #83', async ({
  page,
}, info) => {
  await mockReports(page);
  await page.route('**/api/admin/reports**', (route) => {
    const p = new URL(route.request().url()).searchParams;
    if (p.get('view') !== 'simple-orders') return route.fallback();
    return route.fulfill({
      json: {
        ok: true,
        totalCount: 1,
        orders: [
          {
            orderId: recordId,
            orderNo: 83,
            displayOrderLabel: 'ON-7',
            status: 'COMPLETED',
            occurredAt: p.get('to') + 'T10:00:00Z',
            netMinor: 94000,
          },
        ],
      },
    });
  });
  await page.goto('/reports');
  await page
    .getByRole('button', { name: /Net sales/i })
    .first()
    .click();
  await expect(page.getByRole('link', { name: /Order ON-7/ })).toHaveAttribute(
    'href',
    '/orders/' + recordId,
    { timeout: 3000 },
  );
  await expect(page.getByRole('link', { name: /Order #83/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('reports-identity.png') });
});
