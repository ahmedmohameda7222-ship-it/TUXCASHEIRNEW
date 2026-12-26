import type { AdminOrderDetail, AdminReasonCodeConfiguration } from '@tux/admin-contracts';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { CancelOrderSheet } from './CancelOrderSheet';
import { RefundReturnPage } from './RefundReturnPage';
import { buildOrderSearchUrl } from './useOrders';

const cancellationReason: AdminReasonCodeConfiguration = {
  id: '10000000-0000-4000-8000-000000000001',
  scope: 'BUSINESS',
  key: 'CUSTOMER_REQUEST',
  family: 'CANCELLATION',
  label: 'Customer request',
  active: true,
  version: 3,
};

const refundReason: AdminReasonCodeConfiguration = {
  ...cancellationReason,
  id: '10000000-0000-4000-8000-000000000002',
  key: 'QUALITY_ISSUE',
  family: 'REFUND_RETURN',
  label: 'Quality issue',
};

const order: AdminOrderDetail = {
  id: '20000000-0000-4000-8000-000000000001',
  shopId: '20000000-0000-4000-8000-000000000002',
  status: 'DONE',
  operationalRevision: 7,
  source: 'POS',
  displayOrderNo: 42,
  displayOrderLabel: '#42',
  createdAt: '2026-09-22T18:00:00.000Z',
  totalMinor: 12500,
  customer: null,
  fulfillment: null,
  payments: [
    {
      id: '30000000-0000-4000-8000-000000000001',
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
      id: '40000000-0000-4000-8000-000000000001',
      productId: '40000000-0000-4000-8000-000000000002',
      productName: 'TUX Burger',
      quantity: 2,
      unitPriceMinor: 6250,
      itemNote: null,
      modifiers: [],
      comboBeverages: [],
      postedReturnQuantity: 0,
      pendingReturnQuantity: 0,
      remainingReturnableQuantity: 2,
    },
  ],
  statusHistory: [],
  financialEvents: [],
  inventoryMovements: [],
  auditEvents: [],
};

describe('Orders Task 2 controls', () => {
  it('clearly separates estimated return gross valuation from customer refunds and stock effects', () => {
    const html = renderToStaticMarkup(
      <RefundReturnPage
        mode="return"
        order={order}
        reasons={[refundReason]}
        refunding={false}
        returning={false}
        onCancel={vi.fn()}
        onRefund={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    expect(html).toContain('Estimated gross return item valuation');
    expect(html).toContain('This is not a refund or stock movement');
    expect(html).toContain('order-level discounts');
  });

  it('shows only eligible remaining refundable balance and excludes blocked methods', () => {
    const html = renderToStaticMarkup(
      <RefundReturnPage
        mode="refund"
        order={{
          ...order,
          payments: [
            {
              ...order.payments[0]!,
              remainingRefundableMinor: 4500,
              postedRefundMinor: 5000,
              pendingRefundMinor: 3000,
            },
            {
              ...order.payments[0]!,
              id: '30000000-0000-4000-8000-000000000002',
              methodLabel: 'Nonrefundable digital',
              refundAllowedSnapshot: false,
              remainingRefundableMinor: 0,
            },
          ],
        }}
        reasons={[refundReason]}
        refunding={false}
        returning={false}
        onCancel={vi.fn()}
        onRefund={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    expect(html).toContain('Available to refund');
    expect(html).toContain('45.00 EGP');
    expect(html).toContain('Historical reserved');
    expect(html).toContain('30.00 EGP');
    expect(html).not.toContain('Nonrefundable digital');
  });

  it('shows actual remaining returnable quantity instead of original quantity', () => {
    const html = renderToStaticMarkup(
      <RefundReturnPage
        mode="return"
        order={{
          ...order,
          items: [
            {
              ...order.items[0]!,
              postedReturnQuantity: 1,
              pendingReturnQuantity: 0,
              remainingReturnableQuantity: 1,
            },
          ],
        }}
        reasons={[refundReason]}
        refunding={false}
        returning={false}
        onCancel={vi.fn()}
        onRefund={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    expect(html).toContain('remaining 1');
    expect(html).toContain('already returned 1');
    expect(html).toContain('max="1"');
  });

  it('mounts the real OrdersPage at /orders', async () => {
    const source = await readFile(resolve('apps/admin/src/app/routes.tsx'), 'utf8');
    expect(source).toContain('const OrdersPage = lazy(() =>');
    expect(source).toContain("import('../orders/OrdersPage')");
    expect(source).toContain('default: module.OrdersPage');
    expect(source).toContain("if (route.path === '/orders') return <OrdersPage />;");
  });

  it('builds shop-scoped search filters for the trusted Orders BFF', () => {
    const url = buildOrderSearchUrl({
      shopId: 'shop-a',
      query: 'Mona',
      statuses: ['ACTIVE', 'DONE'],
      source: 'POS',
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-09-22T23:59:59.999Z',
      cursor: null,
      limit: 50,
    });
    expect(url).toContain('/api/admin/orders?');
    expect(url).toContain('shopId=shop-a');
    expect(url).toContain('q=Mona');
    expect(url).toContain('status=ACTIVE');
    expect(url).toContain('status=DONE');
    expect(url).toContain('source=POS');
    expect(url).toContain('from=2026-09-01T00%3A00%3A00.000Z');
  });

  it('uses configured cancellation reasons and requires acting-user re-PIN input', () => {
    const html = renderToStaticMarkup(
      <CancelOrderSheet
        reasons={[cancellationReason]}
        pending={false}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(html).toContain('Customer request');
    expect(html).toContain('Admin PIN');
    expect(html).toContain('Confirm cancellation');
  });

  it('keeps refund and item-return actions in separate reason-coded sheets', () => {
    const refundHtml = renderToStaticMarkup(
      <RefundReturnPage
        mode="refund"
        order={order}
        reasons={[refundReason]}
        refunding={false}
        returning={false}
        onCancel={vi.fn()}
        onRefund={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    const returnHtml = renderToStaticMarkup(
      <RefundReturnPage
        mode="return"
        order={order}
        reasons={[refundReason]}
        refunding={false}
        returning={false}
        onCancel={vi.fn()}
        onRefund={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    expect(refundHtml).toContain('Quality issue');
    expect(refundHtml).toContain('Cash');
    expect(refundHtml).toContain('Admin PIN');
    expect(refundHtml).toContain('Submit refund');
    expect(refundHtml).not.toContain('Return selected items');
    expect(returnHtml).toContain('TUX Burger');
    expect(returnHtml).toContain('Return selected items');
    expect(returnHtml).toContain('does not refund or restock');
    expect(returnHtml).not.toContain('Submit refund');
  });
});
