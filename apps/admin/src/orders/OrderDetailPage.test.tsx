import type { AdminOrderDetail } from '@tux/admin-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { OrderDetailPage } from './OrderDetailPage';

const fixture: AdminOrderDetail = {
  id: '11111111-1111-4111-8111-111111111111',
  shopId: '22222222-2222-4222-8222-222222222222',
  status: 'ACTIVE',
  operationalRevision: 4,
  source: 'POS',
  displayOrderNo: 42,
  displayOrderLabel: '#42',
  createdAt: '2026-09-21T03:00:00.000Z',
  totalMinor: 12500,
  customer: {
    contactId: '33333333-3333-4333-8333-333333333333',
    name: 'Mona',
    normalizedPhone: '+201000000000',
  },
  fulfillment: {
    orderTypeLabel: 'Delivery',
    behavior: 'DELIVERY',
    address: 'Road 9, Maadi',
    deliveryZoneLabel: 'Maadi',
    finalDeliveryFeeMinor: 1500,
  },
  payments: [
    {
      id: '44444444-4444-4444-8444-444444444444',
      methodLabel: 'Cash',
      logicType: 'CASH',
      allocatedMinor: 12500,
      receivedMinor: 15000,
      changeMinor: 2500,
    },
  ],
  items: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      productId: '66666666-6666-4666-8666-666666666666',
      productName: 'TUX Burger',
      quantity: 1,
      unitPriceMinor: 11000,
      itemNote: 'No onions',
      modifiers: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          label: 'Extra cheese',
          quantity: 1,
          unitPriceMinor: 500,
        },
      ],
      comboBeverages: [
        {
          productId: '88888888-8888-4888-8888-888888888888',
          label: 'Cola',
        },
      ],
    },
  ],
  statusHistory: [
    {
      id: '99999999-9999-4999-8999-999999999999',
      eventType: 'PLACED',
      operationalRevision: 0,
      fromStatus: null,
      toStatus: 'ACTIVE',
      workerName: 'Ahmed',
      adminEmployeeId: null,
      reason: null,
      note: null,
      createdAt: '2026-09-21T03:00:00.000Z',
    },
  ],
  inventoryMovements: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      inventoryItemId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      movementType: 'ORDER_RESERVATION',
      quantityDeltaMicros: 0,
      reservedDeltaMicros: 1_000_000,
      createdAt: '2026-09-21T03:00:00.000Z',
    },
  ],
  financialEvents: [],
  auditEvents: [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      actionType: 'ORDER_VIEWED',
      actorEmployeeId: null,
      createdAt: '2026-09-21T03:01:00.000Z',
    },
  ],
};

function render(order: AdminOrderDetail): string {
  return renderToStaticMarkup(
    <OrderDetailPage
      order={order}
      canCancel
      canRefund
      cancelling={false}
      refunding={false}
      returning={false}
      onCancel={vi.fn()}
      onRefund={vi.fn()}
      onReturn={vi.fn()}
    />,
  ).replace(/[\u00a0\u202f]/g, ' ');
}

describe('OrderDetailPage', () => {
  it('prioritizes real customer and fulfillment above detailed items, and moves immutable identity to a disclosure', () => {
    const html = render(fixture);
    expect(html).toContain('Order #42');
    expect(html).toContain('Full order identity and references');
    expect(html.indexOf('id="order-detail-customer"')).toBeLessThan(
      html.indexOf('id="order-detail-items"'),
    );
    expect(html.indexOf('id="order-detail-fulfillment"')).toBeLessThan(
      html.indexOf('id="order-detail-items"'),
    );
    expect(html).toContain('11111111-1111-4111-8111-111111111111');
    expect(html).toContain('Business day: Not available');
  });

  it('keeps one inspector without navigation duplication and retains audit facts', () => {
    const html = render({ ...fixture, status: 'DONE' });
    expect(html).not.toContain('aria-label="Order detail sections"');
    expect(html).toContain('<summary>Actions</summary>');
    expect(html).toContain('id="order-detail-items"');
    expect(html).toContain('id="order-detail-history"');
    expect(html).toContain('Inventory effect');
    expect(html).toContain('Administrative history');
    expect(html).not.toContain('New order</button>');
  });

  it('shows canonical delivery dispatch time, expected payment, and no rider workflow', () => {
    const html = render({
      ...fixture,
      status: 'ACTIVE',
      deliverySettlementDeferred: true,
      delivery: {
        state: 'OUT_FOR_DELIVERY',
        dispatchedAt: '2026-09-21T04:00:00.000Z',
        settledAt: null,
      },
    });
    expect(html).toContain('Out for delivery');
    expect(html).toContain('Dispatched');
    expect(html).toContain('2026-09-21T04:00:00.000Z');
    expect(html).toContain('Expected payment');
    expect(html).toContain('Awaiting settlement from the delivery company.');
    expect(html).not.toContain('Cash received');
    expect(html).not.toContain('Rider not assigned');
    expect(html).not.toContain('Assigned rider:');
    expect(html).not.toContain('/delivery?orderId=');
  });

  it('does not present failed delivery allocations as collected or refundable', () => {
    const html = render({
      ...fixture,
      status: 'RETURNED',
      deliverySettlementDeferred: true,
      delivery: { state: 'RETURNED', dispatchedAt: '2026-09-21T04:00:00.000Z', settledAt: null },
    });
    expect(html).toContain('Payment not collected');
    expect(html).not.toContain('Cash received');
    expect(html).not.toContain('Issue refund');
  });

  it('shows a reversible historical settlement without allowing a second refund', () => {
    const html = render({
      ...fixture,
      status: 'RETURNED',
      deliverySettlementDeferred: true,
      delivery: {
        state: 'RETURNED',
        dispatchedAt: '2026-09-21T04:00:00.000Z',
        settledAt: '2026-09-21T05:00:00.000Z',
      },
    });
    expect(html).toContain('Settlement reversed');
    expect(html).not.toContain('Cash received');
    expect(html).not.toContain('Issue refund');
  });

  it('renders immutable financial snapshots and distinct refund / return accounting totals', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      businessDayId: '2026-day-1',
      operatorName: 'Cashier A',
      itemsSubtotalMinor: 11500,
      discountMinor: 1000,
      serviceChargeMinor: 500,
      taxMinor: 0,
      financialEvents: [
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          kind: 'REFUND',
          state: 'POSTED',
          amountMinor: 2500,
          approvalRequestId: null,
          reason: {
            id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            key: 'QUALITY_ISSUE',
            label: 'Quality issue',
            family: 'REFUND_RETURN',
            configurationVersion: 3,
          },
          createdAt: '2026-09-21T03:10:00.000Z',
        },
      ],
    });
    expect(html).toContain('Business day');
    expect(html).toContain('Cashier A');
    expect(html).toContain('Items subtotal');
    expect(html).toContain('Discount');
    expect(html).toContain('Service charge');
    expect(html).toContain('Tax');
    expect(html).toContain('Posted refunds');
    expect(html).toContain('Net after posted refunds');
    expect(html).toContain('Outstanding settlement');
  });

  it('uses immutable modifier snapshots in the complete line total for multiple items', () => {
    const html = render({
      ...fixture,
      items: [
        {
          ...fixture.items[0]!,
          quantity: 2,
          unitPriceMinor: 11000,
          modifiers: [{ id: null, label: 'Extra cheese', quantity: 2, unitPriceMinor: 500 }],
        },
      ],
    });
    expect(html).toContain('Base unit');
    expect(html).toContain('Unit incl. extras');
    expect(html).toContain('EGP 120.00');
    expect(html).toContain('EGP 240.00');
    expect(html).toContain('Line total before discounts');
  });

  it('only offers cancellation for unpaid active orders and refund/return for completed orders', () => {
    expect(render({ ...fixture, status: 'ACTIVE', payments: [] })).toContain('Cancel order');
    expect(render({ ...fixture, status: 'ACTIVE' })).not.toContain('Cancel order</button>');
    const done = render({ ...fixture, status: 'DONE' });
    expect(done).toContain('Refund payment');
    expect(done).toContain('Return items');
    expect(done).not.toContain('Cancel order');
  });

  it('does not expose refund or return actions for cancelled orders', () => {
    const cancelled = render({ ...fixture, status: 'CANCELLED' });
    expect(cancelled).not.toContain('Refund payment');
    expect(cancelled).not.toContain('Return items');
  });

  it('renders approval-pending refund and return reason snapshots without rewriting history', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      financialEvents: [
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          kind: 'REFUND',
          state: 'PENDING_APPROVAL',
          amountMinor: 5000,
          approvalRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          reason: {
            id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            key: 'CUSTOMER_REQUEST',
            label: 'Customer requested refund',
            family: 'REFUND_RETURN',
            configurationVersion: 3,
          },
          createdAt: '2026-09-21T03:10:00.000Z',
        },
        {
          id: '12121212-1212-4121-8121-121212121212',
          kind: 'RETURN',
          state: 'POSTED',
          amountMinor: 11000,
          approvalRequestId: null,
          reason: {
            id: '13131313-1313-4131-8131-131313131313',
            key: 'QUALITY_ISSUE',
            label: 'Quality issue',
            family: 'REFUND_RETURN',
            configurationVersion: 5,
          },
          createdAt: '2026-09-21T03:15:00.000Z',
        },
      ],
    });

    for (const value of [
      'Financial corrections',
      'Refund',
      'Pending Approval',
      'Customer requested refund',
      'Return',
      'Posted',
      'Quality issue',
    ]) {
      expect(html).toContain(value);
    }
  });

  it('renders rejected and failed approvals as terminal financial correction states', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      financialEvents: [
        {
          id: '14141414-1414-4141-8141-141414141414',
          kind: 'REFUND',
          state: 'REJECTED',
          amountMinor: 5000,
          approvalRequestId: '15151515-1515-4151-8151-151515151515',
          reason: {
            id: '16161616-1616-4161-8161-161616161616',
            key: 'CUSTOMER_REQUEST',
            label: 'Customer requested refund',
            family: 'REFUND_RETURN',
            configurationVersion: 3,
          },
          createdAt: '2026-09-21T03:20:00.000Z',
        },
        {
          id: '17171717-1717-4171-8171-171717171717',
          kind: 'RETURN',
          state: 'FAILED',
          amountMinor: 11000,
          approvalRequestId: '18181818-1818-4181-8181-181818181818',
          reason: {
            id: '19191919-1919-4191-8191-191919191919',
            key: 'QUALITY_ISSUE',
            label: 'Quality issue',
            family: 'REFUND_RETURN',
            configurationVersion: 5,
          },
          createdAt: '2026-09-21T03:25:00.000Z',
        },
      ],
    });

    expect(html).toContain('Rejected');
    expect(html).toContain('Failed');
    expect(html).not.toContain('Pending Approval');
  });

  it('shows immutable lifecycle transitions, Cairo timestamps, and actor without exposing internal revision numbers', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      statusHistory: [
        {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          eventType: 'MARKED_DONE',
          operationalRevision: 9,
          fromStatus: 'ACTIVE',
          toStatus: 'DONE',
          workerName: null,
          adminEmployeeId: '11111111-2222-4333-8444-555555555555',
          reason: null,
          note: 'Prepared on shift',
          createdAt: '2026-09-21T23:30:00.000Z',
        },
      ],
    });
    expect(html).toContain('Active → Done');
    expect(html).not.toContain('Revision 9');
    expect(html).toContain('Admin actor: 11111111-2222-4333-8444-555555555555');
    expect(html).toContain('Sep 22, 2026');
    expect(html).toContain('Prepared on shift');
    expect(html).toContain('Audit timestamp');
  });

  it('keeps historical correction details without retired approval links', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      financialEvents: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          kind: 'REFUND',
          state: 'PENDING_APPROVAL',
          amountMinor: 500,
          approvalRequestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          reason: {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            key: 'CUSTOMER_REQUEST',
            label: 'Customer request',
            family: 'REFUND_RETURN',
            configurationVersion: 1,
          },
          createdAt: '2026-10-25T12:00:00.000Z',
        },
      ],
    });
    expect(html).not.toContain('/approvals/');
    expect(html).toContain('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  });

  it('shows each returned item with immutable name, quantity and valuation separately from refunds', () => {
    const html = render({
      ...fixture,
      status: 'DONE',
      financialEvents: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          kind: 'RETURN',
          state: 'POSTED',
          amountMinor: 5750,
          approvalRequestId: null,
          reason: {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            key: 'QUALITY_ISSUE',
            label: 'Quality issue',
            family: 'REFUND_RETURN',
            configurationVersion: 2,
          },
          createdAt: '2026-09-21T11:00:00Z',
          returnItems: [
            {
              orderItemId: '55555555-5555-4555-8555-555555555555',
              productName: 'TUX Burger',
              quantity: 1,
              valuationMinor: 5750,
            },
          ],
        },
      ],
    });
    expect(html).toContain('Returned 1 × TUX Burger');
    expect(html).toContain('Return valuation: EGP 57.50');
    expect(html).toContain('Return valuation; no payment refund implied');
  });

  it('renders immutable order context needed to investigate a lifecycle action', () => {
    const html = render(fixture);

    for (const value of [
      'TUX Burger',
      'Extra cheese',
      'Cola',
      'Mona',
      '+201000000000',
      'Road 9, Maadi',
      'Cash',
      'Order Reservation',
      'Placed',
      'Ahmed',
      'Order Viewed',
    ]) {
      expect(html).toContain(value);
    }
  });
});
