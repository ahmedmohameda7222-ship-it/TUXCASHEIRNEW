import { captureAdminSequence } from './adminViewportSequence';
import {
  capturePremiumScreenshot,
  premiumVisualViewports,
  PREMIUM_EVIDENCE_VIEWPORTS,
  captureTargetedAcceptance,
  verifyTargetedVisualLayout,
} from './premiumVisualEvidence';
import type {
  AdminOrderDetail,
  AdminOrderSummary,
  AdminSessionPrincipal,
} from '@tux/admin-contracts';
import { expect, test, type Page, type Route } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';
import { queryOrdersKpis } from '../apps/admin/server/orders/orderKpiService';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const activeOrderId = '11111111-1111-4111-8111-111111111111';
const doneOrderId = '22222222-2222-4222-8222-222222222222';
const paymentId = '33333333-3333-4333-8333-333333333333';
const activeItemId = '44444444-4444-4444-8444-444444444444';
const doneItemId = '55555555-5555-4555-8555-555555555555';
const refundReasonId = '77777777-7777-4777-8777-777777777777';
const returnReasonId = '88888888-8888-4888-8888-888888888888';
const csrfToken = 'o'.repeat(64);

const ownerSession = {
  principal: {
    employeeId: 'abababab-abab-4bab-8bab-abababababab',
    businessId: 'bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc',
    role: 'OWNER',
    permissions: ['orders.view', 'orders.cancel', 'orders.refund'],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken,
};

function detail(input: {
  id: string;
  status: AdminOrderDetail['status'];
  source: AdminOrderDetail['source'];
  displayOrderNo: number;
  customerName: string;
  phone: string;
  itemId: string;
}): AdminOrderDetail {
  return {
    id: input.id,
    shopId,
    status: input.status,
    operationalRevision: input.status === 'ACTIVE' ? 4 : 7,
    source: input.source,
    displayOrderNo: input.displayOrderNo,
    displayOrderLabel: `#${input.displayOrderNo}`,
    createdAt: '2026-09-21T03:00:00.000Z',
    totalMinor: 12500,
    customer: {
      contactId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
      name: input.customerName,
      normalizedPhone: input.phone,
    },
    fulfillment: {
      orderTypeLabel: input.source === 'ONLINE' ? 'Delivery' : 'Take away',
      behavior: input.source === 'ONLINE' ? 'DELIVERY' : 'TAKE_AWAY',
      address: input.source === 'ONLINE' ? 'Road 9, Maadi' : null,
      deliveryZoneLabel: input.source === 'ONLINE' ? 'Maadi' : null,
      finalDeliveryFeeMinor: input.source === 'ONLINE' ? 1500 : 0,
    },
    payments:
      input.status === 'ACTIVE'
        ? []
        : [
            {
              id: paymentId,
              methodLabel: 'Cash',
              logicType: 'CASH',
              allocatedMinor: 12500,
              receivedMinor: 12500,
              changeMinor: 0,
              refundAllowedSnapshot: true,
              postedRefundMinor: 0,
              pendingRefundMinor: 0,
              remainingRefundableMinor: 12500,
            },
          ],
    items: [
      {
        id: input.itemId,
        productId: 'dededede-dede-4ede-8ede-dededededede',
        productName: 'TUX Burger',
        quantity: 1,
        unitPriceMinor: 12500,
        postedReturnQuantity: 0,
        pendingReturnQuantity: 0,
        remainingReturnableQuantity: 1,
        itemNote: null,
        modifiers: [],
        comboBeverages: [],
      },
    ],
    statusHistory: [
      {
        id: `status-${input.id}`,
        eventType: input.status === 'DONE' ? 'MARKED_DONE' : 'PLACED',
        operationalRevision: input.status === 'DONE' ? 7 : 0,
        fromStatus: input.status === 'DONE' ? 'ACTIVE' : null,
        toStatus: input.status,
        workerName: 'Ahmed',
        adminEmployeeId: null,
        reason: null,
        note: null,
        createdAt: '2026-09-21T03:00:00.000Z',
      },
    ],
    financialEvents: [],
    inventoryMovements: [],
    auditEvents: [],
  };
}

function summary(order: AdminOrderDetail): AdminOrderSummary {
  return {
    id: order.id,
    shopId: order.shopId,
    status: order.status,
    operationalRevision: order.operationalRevision,
    source: order.source,
    displayOrderNo: order.displayOrderNo,
    displayOrderLabel: order.displayOrderLabel,
    createdAt: order.createdAt,
    totalMinor: order.totalMinor,
    customerName: order.customer?.name ?? null,
    normalizedPhone: order.customer?.normalizedPhone ?? null,
    orderTypeLabel: order.fulfillment?.orderTypeLabel ?? 'Take away',
    paymentMethodLabels: [...new Set(order.payments.map((payment) => payment.methodLabel))],
    deliveryState: order.delivery?.state ?? null,
    dispatchedAt: order.delivery?.dispatchedAt ?? null,
    deliverySettlementDeferred: order.deliverySettlementDeferred === true,
  };
}

async function mockOrders(
  page: Page,
  options: {
    emptyOrders?: boolean;
    paidActive?: boolean;
    dispatchedDelivery?: boolean;
    financeVisible?: boolean;
    paginate?: boolean;
    archivedFinancialEvents?: boolean;
    authoritativeIdentities?: boolean;
  } = {},
) {
  let active = detail({
    id: activeOrderId,
    status: 'ACTIVE',
    source: 'POS',
    displayOrderNo: 101,
    customerName: 'Ahmed',
    phone: '+201000000001',
    itemId: activeItemId,
  });
  let done = detail({
    id: doneOrderId,
    status: 'DONE',
    source: 'ONLINE',
    displayOrderNo: 102,
    customerName: 'Mona',
    phone: '+201000000002',
    itemId: doneItemId,
  });
  if (options.authoritativeIdentities) {
    active = { ...active, displayOrderLabel: 'POS-7' };
    done = {
      ...done,
      displayOrderLabel: 'ON-7',
      displayOrderNo: active.displayOrderNo,
      fulfillment: {
        ...done.fulfillment!,
        orderTypeLabel: 'Take away',
        behavior: 'TAKE_AWAY',
        address: null,
        deliveryZoneLabel: null,
        finalDeliveryFeeMinor: 0,
      },
    };
  }
  if (options.archivedFinancialEvents)
    done = {
      ...done,
      financialEvents: [
        {
          id: '10101010-1010-4010-8010-101010101010',
          kind: 'REFUND',
          state: 'POSTED',
          amountMinor: 1250,
          approvalRequestId: null,
          reason: {
            id: refundReasonId,
            key: 'CUSTOMER_REFUND',
            label: 'Customer requested refund',
            family: 'REFUND_RETURN',
            configurationVersion: 3,
          },
          note: null,
          createdAt: '2026-09-23T06:10:00.000Z',
        },
        {
          id: '12121212-1212-4121-8121-121212121212',
          kind: 'RETURN',
          state: 'POSTED',
          amountMinor: 6250,
          approvalRequestId: null,
          reason: {
            id: returnReasonId,
            key: 'QUALITY_ISSUE',
            label: 'Quality issue',
            family: 'REFUND_RETURN',
            configurationVersion: 5,
          },
          note: null,
          createdAt: '2026-09-23T06:12:00.000Z',
        },
      ],
    };
  if (options.paidActive) active = { ...active, payments: done.payments };
  if (options.dispatchedDelivery)
    active = {
      ...active,
      fulfillment: {
        orderTypeLabel: 'Delivery',
        behavior: 'DELIVERY',
        address: 'Road 9, Maadi',
        deliveryZoneLabel: 'Maadi Core',
        finalDeliveryFeeMinor: 2500,
      },
      payments: done.payments,
      deliverySettlementDeferred: true,
      delivery: {
        state: 'OUT_FOR_DELIVERY',
        dispatchedAt: '2026-09-21T03:30:00.000Z',
        settledAt: null,
      },
    };
  const commands: Record<string, unknown>[] = [];
  const searches: URL[] = [];
  const kpiRequests: URL[] = [];

  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        options.financeVisible
          ? {
              ...ownerSession,
              principal: {
                ...ownerSession.principal,
                permissions: [...ownerSession.principal.permissions, 'finance.view'],
              },
            }
          : ownerSession,
      ),
    });
  });

  await page.route('**/api/admin/orders**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === 'GET') {
      expect(url.searchParams.get('shopId')).toBe(shopId);
      if (url.searchParams.get('view') === 'kpis') {
        kpiRequests.push(url);
        // Use the real server date validator in the browser fixture. A mock that
        // returns KPIs unconditionally hid the 6-digit Cairo boundary bug.
        try {
          const result = await queryOrdersKpis(
            { shopId, from: url.searchParams.get('from'), to: url.searchParams.get('to') },
            {
              ...ownerSession.principal,
              permissions: ['orders.view', ...(options.financeVisible ? ['finance.view'] : [])],
            } as AdminSessionPrincipal,
            {
              rpc: async <T>() =>
                ({
                  ok: true,
                  shopId,
                  orderCount: options.emptyOrders ? 0 : 65,
                  activeOrderCount: options.emptyOrders ? 0 : 7,
                  netSalesMinor: options.financeVisible ? (options.emptyOrders ? 0 : 471550) : null,
                  averageOrderMinor: options.financeVisible && !options.emptyOrders ? 7918 : null,
                  denominatorPaidOrderCount: options.financeVisible
                    ? options.emptyOrders
                      ? 0
                      : 58
                    : null,
                }) as T,
            },
          );
          await route.fulfill({ json: result });
        } catch {
          await route.fulfill({ status: 400, json: { error: 'invalid_orders_kpi_range' } });
        }
        return;
      }

      const requestedOrderId = url.searchParams.get('orderId');
      if (requestedOrderId) {
        const selected =
          requestedOrderId === active.id ? active : requestedOrderId === done.id ? done : null;
        await route.fulfill({
          status: selected ? 200 : 404,
          contentType: 'application/json',
          body: JSON.stringify(selected ?? { error: 'order_not_found' }),
        });
        return;
      }

      searches.push(url);
      const term = (url.searchParams.get('q') ?? '').toLowerCase();
      const statuses = url.searchParams.getAll('status');
      const source = url.searchParams.get('source');
      const rows = (options.emptyOrders ? [] : [active, done])
        .filter((order) => statuses.length === 0 || statuses.includes(order.status))
        .filter((order) => !source || order.source === source)
        .filter((order) => {
          if (!term) return true;
          return [order.displayOrderLabel, order.customer?.name, order.customer?.normalizedPhone]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(term));
        })
        .map(summary);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          shopId,
          rows: options.paginate
            ? rows.slice(
                url.searchParams.get('cursor') === 'orders-next-2' ? 1 : 0,
                url.searchParams.get('cursor') === 'orders-next-2' ? 2 : 1,
              )
            : rows,
          nextCursor:
            options.paginate && !url.searchParams.get('cursor') && rows.length > 1
              ? 'orders-next-2'
              : null,
        }),
      });
      return;
    }

    commands.push(request.postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 405, json: { error: 'read_only_test_fixture' } });
  });

  return {
    commands,
    searches,
    kpiRequests,
    get active() {
      return active;
    },
    get done() {
      return done;
    },
  };
}

async function expectReadOnlyOrder(page: Page) {
  await expect(page.locator('.admin-order-detail__actions')).toHaveCount(0);
  for (const name of ['Cancel order', 'Refund payment', 'Return items', 'Print order summary']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('orders search filters real Admin list and keeps order detail read-only', async ({ page }) => {
  const fixture = await mockOrders(page);
  await page.goto('/orders');

  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expectReadOnlyOrder(page);
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await expectReadOnlyOrder(page);

  // The approved Orders view keeps search immediately available; filters remain a disclosure.
  await expect(page.getByRole('searchbox', { name: 'Search', exact: true })).toBeVisible();
  await page.getByLabel('Search').fill('Mona');
  if (await page.getByRole('button', { name: 'Filters', exact: true }).isVisible())
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByRole('combobox', { name: 'Status' }).first().selectOption('DONE');
  await page.getByRole('combobox', { name: 'Source' }).first().selectOption('ONLINE');

  await expect
    .poll(() =>
      fixture.searches.some(
        (url) =>
          url.searchParams.get('q') === 'Mona' &&
          url.searchParams.getAll('status').includes('DONE') &&
          url.searchParams.get('source') === 'ONLINE',
      ),
    )
    .toBe(true);
  await expect(page.getByRole('button', { name: /Open order #102/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Open order #101/ })).toHaveCount(0);
});

test('typing order search coalesces intermediate terms and shows the latest result', async ({
  page,
}) => {
  const fixture = await mockOrders(page);
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search', exact: true });
  await search.pressSequentially('Mona', { delay: 30 });
  await expect
    .poll(() => fixture.searches.some((url) => url.searchParams.get('q') === 'Mona'))
    .toBe(true);
  expect(fixture.searches.map((url) => url.searchParams.get('q')).filter(Boolean)).toEqual([
    'Mona',
  ]);
  await expect(page.getByRole('button', { name: /Open order #102/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Open order #101/ })).toHaveCount(0);
});

test('a slower superseded order search is aborted and cannot replace current results', async ({
  page,
}) => {
  const fixture = await mockOrders(page);
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let priorStarted = false;
  let priorAborted = false;
  page.on('requestfailed', (request) => {
    if (new URL(request.url()).searchParams.get('q') === 'Old') priorAborted = true;
  });
  await page.route('**/api/admin/orders**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== 'Old') return route.fallback();
    priorStarted = true;
    await hold;
    try {
      await route.fulfill({ json: { shopId, rows: [summary(fixture.active)], nextCursor: null } });
    } catch {
      /* Superseded request already canceled. */
    }
  });
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search', exact: true });
  try {
    await search.fill('Old');
    await expect.poll(() => priorStarted).toBe(true);
    await search.fill('Mona');
    await expect(page.getByRole('button', { name: /Open order #102/ })).toBeVisible();
    await expect.poll(() => priorAborted).toBe(true);
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: /Open order #101/ })).toHaveCount(0);
});

test('paid active orders preserve recorded payments without exposing a command', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { paidActive: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expectReadOnlyOrder(page);
  await expect(page.getByRole('region', { name: 'Payments' }).getByRole('listitem')).toContainText(
    'Cash',
  );
  await expect(page.getByRole('region', { name: 'Payments' }).getByRole('listitem')).toContainText(
    'Recorded',
  );
  expect(fixture.commands).toHaveLength(0);
});

test('Completed orders preserve historical refund and returned items without mutation controls on desktop and mobile', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { archivedFinancialEvents: true });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/orders');
    await page.getByRole('button', { name: /Open order #102/ }).click();
    await expectReadOnlyOrder(page);
    const detail = page.getByLabel('Order detail');
    await expect(detail.getByText('Refund', { exact: true })).toBeVisible();
    await expect(detail.getByText(/Posted · Customer requested refund/)).toBeVisible();
    await expect(detail.getByText('Return', { exact: true })).toBeVisible();
    await expect(detail.getByText(/Posted · Quality issue/)).toBeVisible();
    await capturePremiumScreenshot(page, 'order-read-only');
  }
  expect(fixture.commands).toHaveLength(0);
});

const otherShopId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherShopOrderId = 'aaaaaaaa-1111-4111-8111-aaaaaaaa1111';

// These responses deliberately model two independently authorized shops. They
// never write an order or call production endpoints.
async function mockScopedOrderHistory(
  page: Page,
  options: { role?: 'OWNER' | 'MANAGER'; emptyActiveShop?: boolean } = {},
) {
  const role = options.role ?? 'OWNER';
  const principal = {
    ...ownerSession.principal,
    role,
    permissions: role === 'OWNER' ? ownerSession.principal.permissions : ['orders.view'],
    shopIds: [shopId, otherShopId],
    shopSummaries: [
      { id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false },
      { id: otherShopId, name: 'TUX Zamalek', active: false, temporaryClosed: false },
    ],
  };
  const firstOrder = detail({
    id: activeOrderId,
    status: 'ACTIVE',
    source: 'POS',
    displayOrderNo: 101,
    customerName: 'Ahmed Maadi',
    phone: '+201000000001',
    itemId: activeItemId,
  });
  const secondOrder: AdminOrderDetail = {
    ...detail({
      id: otherShopOrderId,
      status: 'DONE',
      source: 'ONLINE',
      displayOrderNo: 902,
      customerName: 'Mona Zamalek',
      phone: '+201000000002',
      itemId: doneItemId,
    }),
    shopId: otherShopId,
  };
  const searches: URL[] = [];
  const details: URL[] = [];
  const commands: unknown[] = [];

  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ principal, csrfToken }),
    }),
  );
  await page.route('**/api/admin/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const requestedShopId = url.searchParams.get('shopId');
    expect(principal.shopIds).toContain(requestedShopId);
    if (request.method() !== 'GET') {
      commands.push(request.postDataJSON());
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'read_only_test_fixture' }),
      });
      return;
    }
    if (url.searchParams.get('view') === 'action-reasons') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ reasons: [] }),
      });
      return;
    }
    const records =
      requestedShopId === shopId ? (options.emptyActiveShop ? [] : [firstOrder]) : [secondOrder];
    const requestedOrderId = url.searchParams.get('orderId');
    if (requestedOrderId) {
      details.push(url);
      const selected = records.find((order) => order.id === requestedOrderId);
      await route.fulfill({
        status: selected ? 200 : 404,
        contentType: 'application/json',
        body: JSON.stringify(selected ?? { error: 'order_not_found_in_scope' }),
      });
      return;
    }
    searches.push(url);
    const term = (url.searchParams.get('q') ?? '').toLowerCase();
    const statuses = url.searchParams.getAll('status');
    const source = url.searchParams.get('source');
    const rows = records
      .filter((order) => statuses.length === 0 || statuses.includes(order.status))
      .filter((order) => !source || source === order.source)
      .filter(
        (order) =>
          !term ||
          [order.displayOrderLabel, order.customer?.name, order.customer?.normalizedPhone]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(term)),
      )
      .map(summary);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ shopId: requestedShopId, rows, nextCursor: null }),
    });
  });
  return { searches, details, commands };
}

test('TUX-006 Owner sees only the active authorized restaurant', async ({ page }) => {
  const requests = await mockScopedOrderHistory(page);
  await page.goto(`/orders/${activeOrderId}`);
  await expect(page.getByText('Search order history.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Order detail').getByText('Ahmed Maadi')).toBeVisible();

  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect(page.getByText('Mona Zamalek')).toHaveCount(0);
  expect(requests.searches.every((url) => url.searchParams.get('shopId') === shopId)).toBe(true);
  expect(requests.details.every((url) => url.searchParams.get('shopId') === shopId)).toBe(true);
  expect(requests.commands).toHaveLength(0);
});

test('TUX-006 empty shop history differs from empty search and filters can be reset', async ({
  page,
}) => {
  const requests = await mockScopedOrderHistory(page);
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  await page.getByLabel('Search').fill('never-matches');
  await expect(page.getByText('No orders match these filters')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear filters' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();

  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  expect(requests.commands).toHaveLength(0);
});

test('TUX-006 empty active restaurant is not an empty filtered search', async ({ page }) => {
  await mockScopedOrderHistory(page, { emptyActiveShop: true });
  await page.goto('/orders');
  await expect(page.getByText('No orders today')).toBeVisible();
  await expect(page.getByText(/New orders will appear here/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
});

test('TUX-006 restricted Manager cannot operate on another shop or a foreign direct detail link', async ({
  page,
}) => {
  const requests = await mockScopedOrderHistory(page, { role: 'MANAGER' });
  // A fresh direct detail navigation is scoped to the manager's initial shop A.
  await page.goto(`/orders/${otherShopOrderId}`);
  await expect(page.getByText('Search order history.', { exact: false })).toBeVisible();
  await expect(page.getByText('Order unavailable', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Order detail').getByText('Mona Zamalek')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to shop orders' }).click();

  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Open order #902/ })).toHaveCount(0);
  expect(
    requests.details.some(
      (url) =>
        url.searchParams.get('shopId') === shopId &&
        url.searchParams.get('orderId') === otherShopOrderId,
    ),
  ).toBe(true);
  expect(requests.commands).toHaveLength(0);
});

for (const viewport of premiumVisualViewports(ADMIN_CORE_VIEWPORTS)) {
  test(`orders remain usable at ${viewport.name} width`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockOrders(page);
    await page.goto('/orders');

    const list = page.locator('.admin-master-detail__list');
    await list.getByRole('button', { name: /Open order #101/ }).click();
    await expect(page.locator('.admin-master-detail__detail')).toBeVisible();
    if (viewport.width <= 1100) {
      await expect(list).toBeHidden();
      await expect(page.getByRole('link', { name: /back to orders/i })).toBeVisible();
    } else {
      await expect(list).toBeVisible();
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    // Full-page screenshots of sticky shell/navigation must start at the real
    // page origin; clicking a lower list row can otherwise displace topbars.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await capturePremiumScreenshot(page, 'orders');
  });
}

if (process.env['P04_P07_CAPTURE'] === '1') {
  for (const viewport of PREMIUM_EVIDENCE_VIEWPORTS) {
    test('orders empty shop scope scene at ' + viewport.width + 'px', async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockOrders(page, { emptyOrders: true });
      await page.goto('/orders');
      await expect(page.getByText('No orders today')).toBeVisible();
      await expect(page.getByRole('button', { name: /Open order #101/ })).toHaveCount(0);
      await capturePremiumScreenshot(page, 'orders-empty');
    });
  }
}

if (process.env['P04_P07_TARGETED_CAPTURE'] === '1') {
  for (const width of [390, 1440] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const entry of ['cold', 'warm'] as const) {
        test(`targeted P05 orders ${theme} ${entry} ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await mockOrders(page);
          await verifyTargetedVisualLayout(page, {
            route: '/orders',
            heading: 'Orders',
            theme,
            entry,
          });
          await captureTargetedAcceptance(page, 'p05', 'orders', theme, entry);
        });
      }
    }
  }
}

test('approved desktop order directory exposes named data columns without fake selection actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 960 });
  await mockOrders(page);
  await page.goto('/orders');
  const header = page.locator('.admin-orders-list__columns');
  await expect(header).toBeVisible();
  for (const label of ['Order', 'Customer', 'Type', 'Payment', 'Amount', 'Status', 'Date & time']) {
    await expect(header).toContainText(label);
  }
  const first = page.locator('.admin-order-row').first();
  await expect(first.locator('.admin-order-row__number')).toContainText('#101');
  await expect(first.locator('.admin-order-row__customer')).toContainText('Ahmed');
  await expect(first.locator('.admin-order-row__source')).toContainText('In-store');
  await expect(first.locator('.admin-order-row__status')).toContainText('Active');
  await expect(page.getByRole('button', { name: 'Bulk cancel' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('O2 KPIs remain shop-wide when only two directory rows are loaded', async ({ page }) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  const strip = page.locator('dl[aria-label="Orders key metrics"]');
  await expect(strip).toContainText('65');
  await expect(strip).toContainText('7');
  await expect(strip).toContainText('EGP 4,715.50');
  await expect(strip).not.toContainText('EGP 79.18');
  expect(fixture.kpiRequests).toHaveLength(1);
  expect(fixture.kpiRequests[0]?.searchParams.get('cursor')).toBeNull();
});

test('O2 financial KPI fields never reveal money to orders-only viewer', async ({ page }) => {
  await mockOrders(page);
  await page.goto('/orders');
  const strip = page.locator('dl[aria-label="Orders key metrics"]');
  await expect(strip).toContainText('Requires finance access');
  await expect(strip).not.toContainText('EGP 4,715.50');
  await expect(strip).toContainText('65');
});

test('O2 zero paid orders do not show average value in Orders', async ({ page }) => {
  await mockOrders(page, { emptyOrders: true, financeVisible: true });
  await page.goto('/orders');
  const strip = page.locator('dl[aria-label="Orders key metrics"]');
  await expect(strip).not.toContainText('Average Order Value');
  await expect(strip).toContainText('EGP 0.00');
});

test('O1 nextCursor reveals additional server rows without changing the full-shop KPI', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { paginate: true, financeVisible: true });
  await page.goto('/orders');
  const list = page.getByRole('region', { name: 'Orders' });
  await expect(list.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  await expect(list.getByRole('button', { name: /Open order #102/ })).toHaveCount(0);
  await expect(page.locator('dl[aria-label="Orders key metrics"]')).toContainText('65');
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(list.getByRole('button', { name: /Open order #102/ })).toBeVisible();
  await expect(list.getByRole('button', { name: /Open order #101/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect
    .poll(() => fixture.searches.some((url) => url.searchParams.get('cursor') === 'orders-next-2'))
    .toBe(true);
  await expect(page.locator('dl[aria-label="Orders key metrics"]')).toContainText('65');
  expect(fixture.kpiRequests).toHaveLength(1);
});

for (const width of [1100, 720] as const) {
  test(`Orders inspector landmarks remain reachable at ${width}px CSS viewport`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockOrders(page);
    await page.goto('/orders');
    await page.getByRole('button', { name: /Open order #101/ }).click();
    if (width === 1100) {
      await expect(page.locator('.admin-master-detail__list')).toBeHidden();
      await expect(page.getByRole('link', { name: /back to orders/i })).toBeVisible();
    }
    await expect(page.getByRole('navigation', { name: 'Order detail sections' })).toHaveCount(0);
    await expect(page.locator('#order-detail-history')).toBeVisible();
    await page.locator('#order-detail-history').scrollIntoViewIfNeeded();
    await expect(page.locator('#order-detail-history')).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await capturePremiumScreenshot(page, 'orders-inspector');
  });
}

test('approved Orders 1536×1024 reference composition remains fully navigable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  const stripPosition = await page.locator('dl[aria-label="Orders key metrics"]').boundingBox();
  expect(stripPosition?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(300);
  await expect(page.getByText('Search order history.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Online orders' })).toBeVisible();
  const kpis = page.getByLabel('Orders key metrics');
  for (const exactLabel of ['Total Orders', 'Net Revenue', 'Active Orders']) {
    await expect(kpis.getByText(exactLabel, { exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expect(page.getByRole('navigation', { name: 'Order detail sections' })).toHaveCount(0);
  await expect(page.locator('.admin-master-detail__list')).toBeVisible();
  const kpiBox = await page.locator('dl[aria-label="Orders key metrics"]').boundingBox();
  const inspectorBox = await page.locator('.admin-master-detail__detail').boundingBox();
  expect(kpiBox).not.toBeNull();
  expect(inspectorBox).not.toBeNull();
  expect(kpiBox!.x + kpiBox!.width).toBeLessThanOrEqual(inspectorBox!.x);
  expect(inspectorBox!.y).toBeLessThan(110);
  expect(inspectorBox!.height).toBeGreaterThan(800);
  const revenueHeight = await page
    .locator('dl[aria-label="Orders key metrics"] .admin-metric-strip__tile')
    .filter({ hasText: 'Net Revenue' })
    .locator('dd')
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(revenueHeight).toBeGreaterThanOrEqual(24);
  expect(revenueHeight).toBeLessThanOrEqual(68);
  const completedStatus = page.locator('.admin-order-row__status').filter({ hasText: 'Completed' });
  const statusHeight = await completedStatus.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(statusHeight).toBeLessThanOrEqual(28);

  const itemAmount = page
    .locator('.admin-order-detail__row')
    .first()
    .locator('span:last-child strong');
  const itemCaption = page
    .locator('.admin-order-detail__row')
    .first()
    .locator('span:last-child small');
  const amountBox = await itemAmount.boundingBox();
  const captionBox = await itemCaption.boundingBox();
  expect(amountBox).not.toBeNull();
  // Quantity-one, undiscounted item already has a line amount. The old
  // duplicate caption is now deliberately print-only.
  expect(captionBox).toBeNull();
  await expect(itemCaption).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await capturePremiumScreenshot(page, 'orders-reference');
  // The approved static reference is exactly one 1536 × 1024 viewport, not
  // a browser full-page image extending below the fold.
  if (process.env['TUX_ADMIN_EIGHT_TABS_CAPTURE'] === '1') {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({
      path: 'artifacts/p04-p07/orders-reference-1536x1024.png',
      fullPage: false,
      animations: 'disabled',
    });
  }
});

test('O1 date filters transmit Cairo-converted UTC instants to both Orders and full-shop KPIs', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('combobox', { name: 'Date range' }).selectOption('custom');
  const from = page.getByLabel('From date/time (Cairo)');
  const to = page.getByLabel('To date/time (Cairo)');
  await from.fill('2026-10-01T08:30');
  await to.fill('2026-10-01T10:30');
  await expect
    .poll(() =>
      fixture.searches.some(
        (url) =>
          url.searchParams.get('from') === '2026-10-01T05:30:00.000Z' &&
          url.searchParams.get('to') === '2026-10-01T07:30:00.000Z',
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      fixture.kpiRequests.some(
        (url) =>
          url.searchParams.get('from') === '2026-10-01T05:30:00.000Z' &&
          url.searchParams.get('to') === '2026-10-01T07:30:00.000Z',
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await expect(page.getByRole('combobox', { name: 'Date range' })).toHaveValue('today');
  // Returning to a cached, unfiltered query need not issue an unnecessary
  // second network request; validate the visible canonical result instead.
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  await expect(page.locator('dl[aria-label="Orders key metrics"]')).toContainText('65');
});

test('O1 reversed Cairo range never submits an invalid list or money-aggregation query', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await expect(page.locator('dl[aria-label="Orders key metrics"]')).toContainText('65');
  await page.getByRole('combobox', { name: 'Date range' }).selectOption('custom');
  await page.getByLabel('To date/time (Cairo)').fill('2026-10-01T08:30');
  await page.getByLabel('From date/time (Cairo)').fill('2026-10-02T10:30');
  await expect(page.getByRole('alert')).toContainText(
    'Start date/time must be before end date/time',
  );
  const oldSearches = fixture.searches.length;
  const oldKpis = fixture.kpiRequests.length;
  await page.waitForTimeout(100);
  expect(fixture.searches).toHaveLength(oldSearches);
  expect(fixture.kpiRequests).toHaveLength(oldKpis);
  await expect(page.getByRole('link', { name: /Export up to/ })).toHaveCount(0);
});

test('O3 inspector archives are hidden from daily review but print preserves immutable facts', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #101/ }).click();
  const detail = page.getByLabel('Order detail');
  const identity = detail.getByText('Full order identity and references', { exact: true });
  const reconciliation = detail.getByText('Financial reconciliation breakdown', { exact: true });
  await expect(identity).toBeHidden();
  await expect(reconciliation).toBeHidden();
  // Print remains complete without exposing duplicate screen information.
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(detail.getByText('Unique order reference:', { exact: false })).toBeVisible();
  await expect(detail.getByText('Allocated payments', { exact: true })).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: 'screen' });
  await expect(detail.getByText('Unique order reference:', { exact: false })).toBeHidden();
  await expect(detail.getByText('Allocated payments', { exact: true })).toBeHidden();
});

test('owner Orders starts on Cairo today, has only three metrics and a compact contextual inspector', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/orders');
  await expect(page.getByRole('combobox', { name: 'Date range' })).toHaveValue('today');
  await expect
    .poll(() =>
      fixture.searches.some((url) => url.searchParams.has('from') && url.searchParams.has('to')),
    )
    .toBe(true);
  await expect(page.getByLabel('Orders key metrics').locator('dt')).toHaveCount(3);
  await expect(page.getByText('Average Order Value', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Canonical orders', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Export up to/ })).toHaveCount(0);
  await expect(page.locator('.admin-orders-list__columns')).toContainText('Payment');
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await expect(page.getByRole('navigation', { name: 'Order detail sections' })).toHaveCount(0);
  await expectReadOnlyOrder(page);
  expect(fixture.commands).toHaveLength(0);
});

test('website requests are read-only and accepted requests link back to the single real order', async ({
  page,
}) => {
  const fixture = await mockOrders(page);
  await page.route('**/api/admin/orders**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('view') !== 'online-requests') return route.fallback();
    const accepted = params.get('status') === 'ACCEPTED';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId,
        nextCursor: null,
        rows: [
          {
            id: 'secret-internal-request-id',
            shopId,
            status: accepted ? 'ACCEPTED' : 'PENDING',
            customerName: 'Online customer',
            normalizedPhone: '01000000000',
            fulfillmentPreference: 'PICKUP',
            paymentPreference: 'CASH',
            trustedItems: [{ productName: 'TUX Burger', quantity: 2, productId: 'technical-id' }],
            itemsSubtotalMinor: 25000,
            createdAt: '2026-10-01T10:00:00Z',
            resolvedAt: null,
            acceptedOrderId: accepted ? doneOrderId : null,
            rejectionReason: null,
            sourceFingerprint: 'internal-fingerprint',
            catalogRevision: 'internal-revision',
          },
        ],
      }),
    });
  });
  await page.goto('/orders');
  await page.getByRole('button', { name: 'Online orders' }).click();
  await expect(page.getByLabel('Request status')).toHaveValue('PENDING');
  await expect(page.getByText('Online customer', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/orders-owner-online.png', animations: 'disabled' });
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (process.env['TUX_ORDERS_FOLLOWUP_CAPTURE'])
    await page.screenshot({
      path: 'test-results/orders-second-online-mobile.png',
      animations: 'disabled',
    });
  await page.getByText('Submitted items', { exact: true }).click();
  await expect(page.getByText('2 × TUX Burger', { exact: true })).toBeVisible();
  await expect(
    page.getByText(/secret-internal-request-id|internal-fingerprint|technical-id/),
  ).toHaveCount(0);
  await page.getByLabel('Request status').selectOption('ACCEPTED');
  await page.getByRole('link', { name: 'Open order', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Order #102' })).toBeVisible();
  expect(fixture.commands).toHaveLength(0);
});

test('adaptive order panel is anchored, expands and closes with original filter and focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #102/ }).click();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  await expect(panel).toBeVisible();
  const compact = (await panel.boundingBox())!;
  expect(compact.y).toBeLessThan(110);
  expect(compact.height).toBeGreaterThan(700);
  await page.getByRole('button', { name: 'Expand order detail' }).click();
  expect((await panel.boundingBox())!.width).toBeGreaterThan(compact.width);
  await page.getByRole('button', { name: 'Close order detail' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: /Open order #102/ })).toBeFocused();
});

test('metrics are real scope-aware actions and only finance-authorized revenue details are opened', async ({
  page,
}) => {
  const mock = await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: 'Active Orders' }).click();
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('ACTIVE');
  await expect
    .poll(() => mock.searches.some((url) => url.searchParams.toString().includes('ACTIVE')))
    .toBe(true);
  await page.getByRole('button', { name: 'Total Orders' }).click();
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('');
  await page.getByRole('button', { name: 'Net Revenue' }).click();
  await expect(page.getByRole('heading', { name: 'Net revenue details' })).toBeVisible();
  await page.getByRole('button', { name: 'Close order detail' }).click();
  await expect(page.getByRole('button', { name: 'Net Revenue' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Online orders' })).toBeVisible();
});

test('mobile selected order shows dedicated detail without preceding metrics or filters', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await expect(page.getByLabel('Orders key metrics')).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Date range' })).toBeHidden();
  await expect(page.getByRole('link', { name: /back to orders/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Order #102' })).toBeInViewport();
  await page.getByRole('link', { name: /back to orders/i }).click();
  await expect(page.getByLabel('Orders key metrics')).toBeVisible();
});

test('owner visual acceptance: adaptive wide workspace and real mobile summary', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: 'Net Revenue' })).toBeVisible();
  expect((await page.locator('main#main-content').boundingBox())!.width).toBeGreaterThan(1500);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: 'test-results/orders-owner-desktop-collapsed.png' });
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await page.screenshot({ path: 'test-results/orders-owner-desktop.png' });
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await page.screenshot({ path: 'test-results/orders-owner-panel.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Close order detail' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    (document.activeElement as HTMLElement)?.blur();
    window.scrollTo(0, 0);
  });
  await expect(page.getByLabel('Orders key metrics')).toBeVisible();
  expect(
    await page
      .locator('.admin-order-row')
      .first()
      .evaluate((el) => el.getBoundingClientRect().top),
  ).toBeLessThan(510);
  await page.screenshot({ path: 'test-results/orders-owner-phone.png' });
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Status' }).selectOption('ACTIVE');
  await page.getByRole('button', { name: 'Filters (1)' }).click();
  await expect(page.getByRole('combobox', { name: 'Status' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible();
  await page.getByRole('button', { name: 'Total Orders' }).click();
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await page.screenshot({
    path: 'test-results/orders-owner-phone-detail.png',
    animations: 'disabled',
  });
  await expect(page.getByRole('heading', { name: 'Order #102' })).toBeInViewport();
  await page.getByRole('link', { name: /back to orders/i }).click();
  await page.setViewportSize({ width: 320, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const theme of ['light', 'dark'] as const) {
  test('status label contrast against actual badge surface in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await mockOrders(page, { financeVisible: true });
    await page.goto('/orders');
    await expect(page.locator('.admin-order-row__status').first()).toBeVisible();
    const ratios = await page.locator('.admin-order-row__status').evaluateAll((nodes) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d')!;
      const luminance = (color: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const channels = Array.from(ctx.getImageData(0, 0, 1, 1).data)
          .slice(0, 3)
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
      };
      return nodes.map((node) => {
        const style = getComputedStyle(node);
        const a = luminance(style.color),
          b = luminance(style.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    });
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
}

test('owner requested: mobile custom dates fit the viewport with rounded controls and preserve zoom accessibility', async ({
  page,
}) => {
  await mockOrders(page, { financeVisible: true });
  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/orders');
    await page.getByRole('combobox', { name: 'Date range' }).selectOption('custom');
    await page.getByLabel('From date/time (Cairo)').fill('2026-10-01T08:30');
    await page.getByLabel('To date/time (Cairo)').fill('2026-10-02T18:30');
    const boxes = await page.locator('.admin-orders-custom-date input').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect(),
          s = getComputedStyle(node);
        return { left: r.left, right: r.right, font: parseFloat(s.fontSize) };
      }),
    );
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width + 1);
      expect(box.font).toBeGreaterThanOrEqual(16);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    const clear = page.getByRole('button', { name: 'Clear filters', exact: true });
    await expect(clear).toBeVisible();
    expect(
      await clear.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius)),
    ).toBeGreaterThanOrEqual(8);
    await expect(page.locator('meta[name="viewport"]')).not.toHaveAttribute(
      'content',
      /user-scalable=no|maximum-scale=1(?:\.0)?(?:,|$)/,
    );
    if (width === 390 && process.env['TUX_ORDERS_FOLLOWUP_CAPTURE'])
      await page.screenshot({
        path: 'test-results/orders-followup-mobile-dates.png',
        animations: 'disabled',
      });
  }
});

test('owner requested: push-layout right panel supports multiple order tabs and independent expansion', async ({
  page,
}) => {
  await mockOrders(page, { financeVisible: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  if (process.env['TUX_ORDERS_FOLLOWUP_CAPTURE']) {
    await page.screenshot({
      path: 'test-results/orders-followup-desktop.png',
      animations: 'disabled',
    });
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await page.screenshot({
      path: 'test-results/orders-followup-sidebar-collapsed.png',
      animations: 'disabled',
    });
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
  }
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await page.getByRole('button', { name: /Open order #102/ }).click();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  await expect(panel.getByRole('tab', { name: 'Order #101', exact: true })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Order #102', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await panel.getByRole('tab', { name: 'Order #101', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'Order #101', exact: true })).toBeVisible();
  await panel.getByRole('tab', { name: 'Order #101', exact: true }).press('ArrowRight');
  await expect(panel.getByRole('tab', { name: 'Order #102', exact: true })).toBeFocused();
  await expect(panel.getByRole('heading', { name: 'Order #102', exact: true })).toBeVisible();
  await panel.getByRole('tab', { name: 'Order #102', exact: true }).press('ArrowLeft');
  await expect(panel.getByRole('heading', { name: 'Order #101', exact: true })).toBeVisible();

  const list = page.locator('.admin-master-detail__list');
  const before = (await list.boundingBox())!;
  const compact = (await panel.boundingBox())!;
  if (process.env['TUX_ORDERS_FOLLOWUP_CAPTURE'])
    await page.screenshot({
      path: 'test-results/orders-followup-tabs.png',
      animations: 'disabled',
    });
  expect(before.x + before.width).toBeLessThanOrEqual(compact.x + 1);
  await panel.getByRole('button', { name: 'Expand order detail' }).click();
  const after = (await list.boundingBox())!;
  const expanded = (await panel.boundingBox())!;
  expect(after.width).toBeLessThan(before.width);
  expect(expanded.width).toBeGreaterThan(compact.width);
  expect(after.x + after.width).toBeLessThanOrEqual(expanded.x + 1);
  if (process.env['TUX_ORDERS_FOLLOWUP_CAPTURE'])
    await page.screenshot({
      path: 'test-results/orders-followup-expanded.png',
      animations: 'disabled',
    });

  await panel.getByRole('button', { name: 'Close Order #101 tab' }).click();
  await expect(panel.getByRole('heading', { name: 'Order #102', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Close order detail' }).click();
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Open tabs (1)' }).click();
  await expect(panel.getByRole('heading', { name: 'Order #102', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await expect(panel.getByRole('tab', { name: 'Order #102', exact: true })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.admin-master-detail__list')).toBeHidden();
  if (process.env['TUX_ORDERS_FOLLOWUP_CAPTURE'])
    await page.screenshot({
      path: 'test-results/orders-followup-mobile-detail.png',
      animations: 'disabled',
      fullPage: true,
    });
});

test('owner requested: screen details contain only useful facts but immutable source data remains printable', async ({
  page,
}) => {
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #102/ }).click();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  await expect(panel.getByText('Financial reconciliation breakdown', { exact: true })).toBeHidden();
  await expect(panel.getByText('Full order identity and references', { exact: true })).toBeHidden();
  await expect(panel.getByText('Timeline and history', { exact: true })).toBeHidden();
  await expect(panel.getByText('Placed', { exact: true })).toBeVisible();
  await expect(panel.getByText('Completed', { exact: true }).last()).toBeVisible();
  await expect(panel.getByText('Inventory effect', { exact: true })).toBeVisible();
  await expect(panel.getByText('Allocated payments', { exact: true })).toBeHidden();
  // The address already contains this delivery zone; keep it in the print record only.
  await expect(panel.getByText('Road 9, Maadi', { exact: true })).toBeVisible();
  await expect(panel.getByText('Maadi', { exact: true })).toBeHidden();
  await expect(panel.getByText(/Base unit/)).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('Unique order reference:', { exact: false })).toBeVisible();
  await expect(page.getByText('Allocated payments', { exact: true })).toBeVisible();
});

test('second visual review: one metric scope, compact order header and focused mobile detail', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await expect(page.getByText('Full shop · Today', { exact: true })).toHaveCount(1);
  const first = page.locator('.admin-order-row').first();
  expect((await first.boundingBox())!.y).toBeLessThan(430);
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expect(page.locator('[data-admin-mobile-nav]')).toBeHidden();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  await expect(panel.locator('header').getByText('Placed', { exact: true })).toBeVisible();
  await expect(panel.getByText('Completed', { exact: true })).toBeHidden();
  await page.getByRole('link', { name: /back to orders/i }).click();
  await expect(page.locator('[data-admin-mobile-nav]')).toBeVisible();
});

test('owner selection design uses a filled surface instead of green indicators', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  const history = page.getByRole('button', { name: 'Order history', exact: true });
  const online = page.getByRole('button', { name: 'Online orders', exact: true });
  const style = (locator: typeof history) =>
    locator.evaluate((el) => {
      const css = getComputedStyle(el);
      return { fill: css.backgroundColor, shadow: css.boxShadow };
    });
  await expect(history).toHaveAttribute('aria-current', 'page');
  expect((await style(history)).shadow).toBe('none');
  const selectedFill = (await style(history)).fill;
  expect(selectedFill).not.toBe((await style(online)).fill);
  await online.click();
  await expect(online).toHaveAttribute('aria-current', 'page');
  expect((await style(online)).shadow).toBe('none');
  expect((await style(online)).fill).toBe(selectedFill);
  await history.click();
  const total = page.getByRole('button', { name: 'Total Orders' });
  await expect(total).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.admin-orders-metrics [data-selected="true"]')).toHaveCSS(
    'box-shadow',
    'none',
  );
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expect(page.locator('.admin-detail-panel__tab[data-selected="true"]')).toHaveCSS(
    'box-shadow',
    'none',
  );
  await page.getByRole('button', { name: 'Close order detail' }).click();
  await page.setViewportSize({ width: 320, height: 844 });
  const mobile = page.locator('[data-admin-mobile-nav] [aria-current="page"]');
  await expect(mobile).toBeVisible();
  expect(await mobile.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('owner inspector resize is in-flow, keyboard accessible, clamped and restored', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #101/ }).click();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  const splitter = page.getByRole('separator', { name: 'Resize order detail' });
  await expect(splitter).toBeVisible({ timeout: 3000 });
  const list = page.locator('.admin-master-detail__list');
  const before = (await panel.boundingBox())!;
  const grip = (await splitter.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 110, grip.y + grip.height / 2, { steps: 10 });
  await page.mouse.up();
  const grown = (await panel.boundingBox())!;
  expect(grown.width).toBeGreaterThan(before.width + 70);
  expect((await list.boundingBox())!.x + (await list.boundingBox())!.width).toBeLessThanOrEqual(
    grown.x + 1,
  );
  await splitter.focus();
  await splitter.press('Home');
  expect((await panel.boundingBox())!.width).toBeCloseTo(340, 0);
  await splitter.press('End');
  expect((await panel.boundingBox())!.width).toBeGreaterThan(grown.width);
  await splitter.press('ArrowRight');
  const saved = (await panel.boundingBox())!.width;
  await page.reload();
  await expect(splitter).toBeVisible();
  expect((await panel.boundingBox())!.width).toBeCloseTo(saved, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(splitter).toBeHidden();
  await expect(list).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('admin theme token pairs preserve readable selected text and essential control edges', async ({
  page,
}) => {
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const result = await page.evaluate(() => {
      const sample = (fg: string, bg: string) => {
        const el = document.createElement('span');
        el.style.color = getComputedStyle(document.documentElement).getPropertyValue(fg);
        el.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue(bg);
        document.body.append(el);
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d')!;
        const luminance = (value: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = value;
          ctx.fillRect(0, 0, 1, 1);
          const pixels = ctx.getImageData(0, 0, 1, 1).data;
          const values = [pixels[0]!, pixels[1]!, pixels[2]!]
            .map((c) => c / 255)
            .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
          return values[0]! * 0.2126 + values[1]! * 0.7152 + values[2]! * 0.0722;
        };
        const css = getComputedStyle(el),
          a = luminance(css.color),
          b = luminance(css.backgroundColor);
        el.remove();
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      return {
        text: sample('--tux-text-secondary', '--tux-surface-selected'),
        boundary: sample('--tux-border-strong', '--tux-surface-panel'),
      };
    });
    expect(result.text).toBeGreaterThanOrEqual(4.5);
    expect(result.boundary).toBeGreaterThanOrEqual(3);
  }
});

test('collapsed inspector keeps the selected order, open tabs and width on a persistent rail', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await page.getByRole('button', { name: /Open order #102/ }).click();
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  const list = page.locator('.admin-master-detail__list');
  const splitter = page.getByRole('separator', { name: 'Resize order detail' });
  await splitter.focus();
  await splitter.press('ArrowLeft');
  const width = (await panel.boundingBox())!.width;
  const fullListWidth = (await list.boundingBox())!.width;
  const selectedUrl = page.url();
  await panel.getByRole('button', { name: 'Collapse order detail' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Reopen order detail' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Reopen order detail' })).toBeFocused();
  await expect(panel.getByRole('heading', { name: 'Order #102' })).toBeHidden();
  await expect(panel.getByRole('tab', { name: 'Order #101' })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Order #102' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(page.url()).toBe(selectedUrl);
  expect((await panel.boundingBox())!.width).toBeLessThan(80);
  expect((await list.boundingBox())!.width).toBeGreaterThan(fullListWidth);
  await page.screenshot({ path: testInfo.outputPath('orders-collapsed-rail.png') });
  await panel.getByRole('button', { name: 'Reopen order detail' }).click();
  await expect(panel.getByRole('heading', { name: 'Order #102' })).toBeVisible();
  expect((await panel.boundingBox())!.width).toBeCloseTo(width, 0);
  await page.screenshot({ path: testInfo.outputPath('orders-reopened-panel.png') });
  await panel.getByRole('button', { name: 'Collapse order detail' }).click();
  await panel.getByRole('tab', { name: 'Order #101', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'Order #101', exact: true })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Order #102', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('link', { name: /back to orders/i })).toBeVisible();
  await expect(list).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('desktop inspector starts below the shared header, touches center content and releases its width', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  const main = page.locator('.admin-shell__content');
  const header = page.locator('.admin-topbar');
  const panel = page.getByRole('complementary', { name: 'Order detail' });
  await expect(page.getByRole('button', { name: /Open order #101/ })).toBeVisible();
  const closed = (await main.boundingBox())!;
  const closedHeader = (await header.boundingBox())!;
  await page.getByRole('button', { name: /Open order #101/ }).click();
  await expect(panel).toBeVisible();
  const bounds = (await panel.boundingBox())!;
  const center = (await main.boundingBox())!;
  const openHeader = (await header.boundingBox())!;
  expect(bounds.y).toBeCloseTo(openHeader.y + openHeader.height, 0);
  expect(bounds.y).toBeCloseTo(center.y, 0);
  expect(openHeader.width).toBeCloseTo(closedHeader.width, 0);
  expect(bounds.y + bounds.height).toBeCloseTo(900, 0);
  expect(bounds.x + bounds.width).toBeCloseTo(1440, 0);
  expect(bounds.x - (center.x + center.width)).toBeLessThanOrEqual(10);
  expect(center.width).toBeLessThan(closed.width - 300);
  expect(
    await panel.evaluate((node) =>
      node.closest('.admin-shell__dock')?.parentElement?.classList.contains('admin-shell__body'),
    ),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('workspace-aligned-orders-panel.png') });
  await panel.getByRole('button', { name: 'Collapse order detail' }).click();
  const rail = (await panel.boundingBox())!;
  expect(rail.y).toBeCloseTo(openHeader.y + openHeader.height, 0);
  expect(rail.y + rail.height).toBeCloseTo(900, 0);
  expect(rail.width).toBeLessThanOrEqual(60);
  expect((await header.boundingBox())!.width).toBeCloseTo(closedHeader.width, 0);
  await page.screenshot({ path: info.outputPath('workspace-aligned-orders-rail.png') });
  await panel.getByRole('button', { name: 'Reopen order detail' }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: /Close .* tab/ }).click();
  await expect(panel).toBeHidden();
  expect((await main.boundingBox())!.width).toBeCloseTo(closed.width, 0);
  await page.screenshot({ path: info.outputPath('workspace-wide-orders-closed.png') });
});

test('dispatched Delivery appears in normal Orders history and cannot be mistaken for collected cash', async ({
  page,
}) => {
  await mockOrders(page, { dispatchedDelivery: true });
  await page.goto('/orders');
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: /Open order #101/ }) });
  await expect(row.getByText('Out for delivery')).toBeVisible();
  await expect(row.getByText('Awaiting payment')).toBeVisible();
  await row.getByRole('button', { name: /Open order #101/ }).click();
  await expect(page.getByText('Expected payment', { exact: true })).toBeVisible();
  await expect(page.getByText('Dispatched', { exact: true })).toBeVisible();
  await expect(page.getByText(/Awaiting settlement from the delivery company/)).toBeVisible();
  await expect(page.getByText('Paid active order', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Rider not assigned')).toHaveCount(0);
});

test('Home Active orders deep link uses all-date active filter, not today-only orders', async ({
  page,
}) => {
  await mockOrders(page);
  const request = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return (
      url.pathname.endsWith('/api/admin/orders') && url.searchParams.get('status') === 'ACTIVE'
    );
  });
  await page.goto('/orders?status=ACTIVE&period=all');
  const url = new URL((await request).url());
  expect(url.searchParams.has('from')).toBe(false);
  expect(url.searchParams.has('to')).toBe(false);
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  const row = page.getByRole('button', { name: /Open order #102/ });
  await expect(row).toBeVisible();
  await captureAdminSequence(page, info, 'orders');
  await row.click();
  await expect(page.getByRole('heading', { name: 'Order #102' })).toBeVisible();
  await captureAdminSequence(page, info, 'order-detail');
});

test('incomplete historical item and delivery breakdown keeps recorded total unchanged', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockOrders(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: /Open order #102/ }).click();
  const totals = page.getByRole('region', { name: 'Order totals' });
  await expect(totals).toContainText('125.00');
  await expect(totals).toContainText('15.00');
  await expect(totals).toContainText('The price breakdown is incomplete');
  await totals.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath('historical-order-price-scope.png'),
    animations: 'disabled',
  });
  expect(fixture.commands).toHaveLength(0);
});

test('visual recovery: approved palette and separated desktop KPI cards', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ colorScheme: 'light' });
  await mockOrders(page, { financeVisible: true });
  await page.goto('/orders');
  await expect(page.getByRole('button', { name: 'Total Orders' })).toBeVisible();
  await expect(page.locator('.admin-shell__content')).toHaveCSS(
    'background-color',
    'rgb(240, 243, 245)',
  );
  const cards = page.locator('.admin-metric-strip--featured .admin-metric-strip__tile');
  const a = (await cards.nth(0).boundingBox())!;
  const b = (await cards.nth(1).boundingBox())!;
  expect(b.x - a.x - a.width).toBeGreaterThanOrEqual(10);
  await page.screenshot({ path: info.outputPath('orders-separated-desktop.png') });
  await page.getByRole('button', { name: /Open order #102/ }).click();
  await expect(page.locator('.admin-orders-list')).toHaveCSS('overflow', 'hidden');
  await page.screenshot({ path: info.outputPath('order-selected-rounded.png') });
});

test('authoritative ON and POS order labels stay distinct and rejected history only appears with a real scoped request', async ({
  page,
}, info) => {
  const fixture = await mockOrders(page, { financeVisible: true, authoritativeIdentities: true });
  let hasRejected = false;
  const calls: URL[] = [];
  await page.route('**/api/admin/orders**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') !== 'online-requests') return route.fallback();
    const rejected = url.searchParams.get('status') === 'REJECTED';
    calls.push(url);
    expect(url.searchParams.get('shopId')).toBe(shopId);
    await route.fulfill({
      json: {
        shopId,
        nextCursor: null,
        rows:
          rejected && !hasRejected
            ? []
            : [
                {
                  id: rejected ? 'fixture-rejected' : 'fixture-pending',
                  shopId,
                  status: rejected ? 'REJECTED' : 'PENDING',
                  onlineOrderNumber: rejected ? 'ON-8' : 'ON-9',
                  customerName: rejected ? 'Fixture rejected customer' : 'Fixture pending customer',
                  normalizedPhone: '01000000000',
                  fulfillmentPreference: 'PICKUP',
                  paymentPreference: 'CASH',
                  trustedItems: [{ productName: 'TUX Burger', quantity: 1 }],
                  itemsSubtotalMinor: 12500,
                  createdAt: '2026-10-01T10:00:00Z',
                  resolvedAt: rejected ? '2026-10-01T10:05:00Z' : null,
                  acceptedOrderId: null,
                  rejectionReason: rejected ? 'internal_reason' : null,
                  customerRejectionReason: rejected ? 'Kitchen closed' : null,
                  catalogRevision: '1',
                  sourceFingerprint: null,
                },
              ],
      },
    });
  });
  await page.goto('/orders?period=all');
  await expect(page.getByRole('button', { name: /Open order POS-7/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Open order ON-7/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Open order #101/ })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('ON-7');
  await expect(page.getByRole('button', { name: /Open order ON-7/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Open order POS-7/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Open order ON-7/ }).click();
  await expect(page.getByRole('heading', { name: 'Order ON-7' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('admin-online-number-detail.png') });
  await page.getByRole('button', { name: 'Close order detail' }).click();
  await page.goto('/orders?view=online-requests&status=PENDING&date=2026-10-01');
  await expect(page.getByText('ON-9', { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      calls.some(
        (c) =>
          c.searchParams.get('status') === 'REJECTED' &&
          c.searchParams.get('limit') === '1' &&
          c.searchParams.get('date') === '2026-10-01',
      ),
    )
    .toBe(true);
  await expect(page.getByRole('option', { name: 'Rejected', exact: true })).toHaveCount(0);
  hasRejected = true;
  await page.reload();
  await expect(page.getByRole('option', { name: 'Rejected', exact: true })).toHaveCount(1);
  await page.getByLabel('Request status').selectOption('REJECTED');
  await expect(page.getByText('ON-8', { exact: true })).toBeVisible();
  await expect(page.getByText('Fixture rejected customer', { exact: true })).toBeVisible();
  await expect(page.getByText('01000000000', { exact: true })).toBeVisible();
  await expect(page.getByText('Rejection reason: Kitchen closed', { exact: true })).toBeVisible();
  await expect(page.getByText('Requested subtotal', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open order', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Orders key metrics')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('admin-rejected-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('admin-rejected-mobile.png') });
  expect(fixture.commands).toHaveLength(0);
});

// A revision hint must refresh both the real list and independent verified KPI
// query. Holding a slow search must never delay the ready-to-fetch KPI sibling.
for (const holdSlowSearch of [false, true]) {
  test(`Orders revision updates before the 20s interval${holdSlowSearch ? ' during a slow sibling search' : ''}`, async ({
    page,
  }) => {
    const fixture = await mockOrders(page, { financeVisible: true });
    let ordersRevision = '0';
    let probes = 0;
    let kpiReads = 0;
    let slowSearchStarted = false;
    let releaseSlowSearch = () => {};
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowSearch = resolve;
    });
    const flags = {
      configuration: '0',
      inventory: '0',
      purchasing: '0',
      finance: '0',
      staff: '0',
      customers: '0',
      whatsapp: '0',
    };
    await page.route(/\/api\/admin\/session\?revisions=1$/, (route) => {
      probes++;
      return route.fulfill({ json: { shopId, scopes: { ...flags, orders: ordersRevision } } });
    });
    await page.route('**/api/admin/orders**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('view') === 'kpis') {
        kpiReads++;
        const changed = ordersRevision !== '0';
        const result = await queryOrdersKpis(
          { shopId, from: url.searchParams.get('from'), to: url.searchParams.get('to') },
          {
            ...ownerSession.principal,
            permissions: ['orders.view', 'finance.view'],
          } as AdminSessionPrincipal,
          {
            rpc: async <T>() =>
              ({
                ok: true,
                shopId,
                orderCount: changed ? 66 : 65,
                activeOrderCount: changed ? 8 : 7,
                netSalesMinor: changed ? 481550 : 471550,
                averageOrderMinor: 7918,
                denominatorPaidOrderCount: changed ? 59 : 58,
              }) as T,
          },
        );
        return route.fulfill({ json: result });
      }
      if (url.searchParams.get('q') === 'slow' && holdSlowSearch && !slowSearchStarted) {
        slowSearchStarted = true;
        await slowGate;
        // This request began before the new revision. Return its old snapshot.
        return route.fallback();
      }
      if (ordersRevision !== '0' && !url.searchParams.get('orderId')) {
        const newest = {
          ...fixture.active,
          id: '99999999-9999-4999-8999-999999999999',
          displayOrderNo: 103,
          displayOrderLabel: '#103',
          customer: { ...fixture.active.customer!, name: 'slow' },
        };
        return route.fulfill({
          json: {
            shopId,
            rows: [summary(newest), summary(fixture.active), summary(fixture.done)],
            nextCursor: null,
          },
        });
      }
      return route.fallback();
    });
    await page.goto('/orders');
    const strip = page.getByLabel('Orders key metrics');
    await expect(strip).toContainText('EGP 4,715.50');
    // Initial catch-up may run while the ordinary list is mounting. Wait for
    // two successful probes so a real changed revision is compared.
    await expect.poll(() => probes, { timeout: 8_000 }).toBeGreaterThanOrEqual(2);
    const initialKpiReads = kpiReads;
    if (holdSlowSearch) {
      await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('slow');
      await expect.poll(() => slowSearchStarted).toBe(true);
    }
    const changedAt = Date.now();
    ordersRevision = '1';
    try {
      await expect(strip).toContainText('EGP 4,815.50', { timeout: 8_000 });
      await expect(strip).toContainText('66');
      console.log(
        `Orders KPI visible after ${Date.now() - changedAt}ms (slow sibling=${holdSlowSearch})`,
      );
      expect(kpiReads).toBe(initialKpiReads + 1);
    } finally {
      releaseSlowSearch();
    }
    await expect(page.getByRole('button', { name: /Open order #103/ })).toBeVisible({
      timeout: 8_000,
    });
    expect(kpiReads).toBe(initialKpiReads + 1);
  });
}

test('private Realtime wake refreshes Orders list and KPI before the next poll; disconnect falls back', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  let revision = '0',
    probes = 0,
    kpiReads = 0,
    lastProbeAt = 0;
  let sendHint: (payload: unknown) => void = () => {};
  let closeSocket: () => void = () => {};
  let joined = false;
  const topic = 'tux:admin:hint:' + '9'.repeat(64),
    provider = 'https://realtime-fixture.invalid';
  const flags = {
    configuration: '0',
    inventory: '0',
    purchasing: '0',
    finance: '0',
    staff: '0',
    customers: '0',
    whatsapp: '0',
  };
  await page.route(/\/api\/admin\/session\?realtime=1$/, (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers()['x-tux-admin-csrf']).toBe(csrfToken);
    return route.fulfill({
      json: {
        shopId,
        topic,
        expiresIn: 120,
        projectUrl: provider,
        publishableKey: 'sb_publishable_' + 'p'.repeat(36),
      },
    });
  });
  await page.routeWebSocket('wss://realtime-fixture.invalid/**', (socket) => {
    socket.onMessage((raw) => {
      const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString()) as [
        string | null,
        string | null,
        string,
        string,
        Record<string, unknown>,
      ];
      const [joinRef, ref, channel, event, payload] = msg;
      if (event === 'phx_join') {
        expect(channel).toBe('realtime:' + topic);
        expect(payload).toMatchObject({
          config: { private: true, broadcast: { ack: false, self: false } },
        });
        socket.send(
          JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]),
        );
        sendHint = (data) =>
          socket.send(
            JSON.stringify([
              joinRef,
              null,
              channel,
              'broadcast',
              { event: 'invalidate', type: 'broadcast', payload: data },
            ]),
          );
        closeSocket = () => socket.close();
        joined = true;
      } else if (event === 'heartbeat' || event === 'phx_leave') {
        socket.send(
          JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]),
        );
      } else throw new Error('Client attempted unexpected websocket publish: ' + event);
    });
  });
  await page.route(/\/api\/admin\/session\?revisions=1$/, (route) => {
    probes++;
    lastProbeAt = Date.now();
    return route.fulfill({ json: { shopId, scopes: { ...flags, orders: revision } } });
  });
  await page.route('**/api/admin/orders**', async (route) => {
    const url = new URL(route.request().url());
    const changed = Number(revision);
    if (url.searchParams.get('view') === 'kpis') {
      kpiReads++;
      const result = await queryOrdersKpis(
        { shopId, from: url.searchParams.get('from'), to: url.searchParams.get('to') },
        {
          ...ownerSession.principal,
          permissions: ['orders.view', 'finance.view'],
        } as AdminSessionPrincipal,
        {
          rpc: async <T>() =>
            ({
              ok: true,
              shopId,
              orderCount: 65 + changed,
              activeOrderCount: 7 + changed,
              netSalesMinor: 471550 + 10000 * changed,
              averageOrderMinor: 7918,
              denominatorPaidOrderCount: 58 + changed,
            }) as T,
        },
      );
      return route.fulfill({ json: result });
    }
    if (changed && !url.searchParams.get('orderId')) {
      const newest = {
        ...fixture.active,
        id: '99999999-9999-4999-8999-999999999999',
        displayOrderNo: 103 + changed - 1,
        displayOrderLabel: `#${103 + changed - 1}`,
      };
      return route.fulfill({
        json: {
          shopId,
          rows: [summary(newest), summary(fixture.active), summary(fixture.done)],
          nextCursor: null,
        },
      });
    }
    return route.fallback();
  });
  await page.goto('/orders');
  const strip = page.getByLabel('Orders key metrics');
  await expect(strip).toContainText('EGP 4,715.50');
  await expect.poll(() => joined, { timeout: 10000 }).toBe(true);
  await expect.poll(() => probes, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
  const count = probes;
  sendHint({ kind: 'invalidate', amount: 1234 });
  await page.waitForTimeout(300);
  expect(probes).toBe(count);
  expect(Date.now() - lastProbeAt).toBeLessThan(1500);
  const started = Date.now(),
    before = kpiReads;
  revision = '1';
  sendHint({ kind: 'invalidate' });
  sendHint({ kind: 'invalidate' });
  await expect(strip).toContainText('EGP 4,815.50', { timeout: 2000 });
  await expect(page.getByRole('button', { name: /Open order #103/ })).toBeVisible({
    timeout: 2000,
  });
  console.log(`Private WS hint to visible KPI+row: ${Date.now() - started}ms`);
  expect(kpiReads).toBe(before + 1);
  closeSocket();
  revision = '2';
  const fallback = Date.now();
  await expect(strip).toContainText('EGP 4,915.50', { timeout: 7500 });
  console.log(`Disconnected fallback to visible KPI: ${Date.now() - fallback}ms`);
});

test('delayed previous owner order read is excluded after sign-out and a different owner PIN', async ({
  page,
}) => {
  const fixture = await mockOrders(page, { financeVisible: true });
  let owner = 'A';
  let release = () => {};
  const hold = new Promise<void>((r) => {
    release = r;
  });
  let oldStarted = false;
  const ownerB = {
    ...ownerSession,
    principal: {
      ...ownerSession.principal,
      employeeId: '99999999-9999-4999-8999-999999999999',
      displayName: 'Fixture Owner B',
    },
    csrfToken: 'b'.repeat(64),
  };
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      status: owner === 'none' ? 401 : 200,
      json:
        owner === 'B' ? ownerB : owner === 'none' ? { error: 'session_required' } : ownerSession,
    }),
  );
  await page.route('**/api/admin/logout', (route) => {
    owner = 'none';
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/admin/login', (route) => {
    owner = 'B';
    return route.fulfill({ json: ownerB });
  });
  await page.route('**/api/admin/orders**', async (route) => {
    const p = new URL(route.request().url()).searchParams;
    if (p.has('view') || p.has('orderId')) return route.fallback();
    const isOld = owner === 'A';
    if (isOld) {
      oldStarted = true;
      await hold;
    }
    const row = {
      ...summary(fixture.active),
      customerName: isOld ? 'Old owner private fixture' : 'Current owner fixture',
      displayOrderLabel: isOld ? 'POS-100' : 'POS-200',
    };
    try {
      await route.fulfill({ json: { shopId, rows: [row], nextCursor: null } });
    } catch {
      /* old canceled read */
    }
  });
  await page.goto('/orders');
  await expect.poll(() => oldStarted).toBe(true);
  try {
    await page.getByRole('button', { name: 'User menu' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
    await page.getByRole('textbox', { name: 'PIN' }).fill('1234');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('button', { name: /Open order POS-200/ })).toBeVisible();
  } finally {
    release();
  }
  await page.waitForTimeout(500);
  await expect(page.getByText('Old owner private fixture', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Open order POS-200/ })).toBeVisible();
});
