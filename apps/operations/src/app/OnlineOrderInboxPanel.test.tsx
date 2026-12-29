import { instant, parseEntityId, type DeliveryZoneId, type ShopId } from '@tux/domain';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OnlineOrderInboxPanel, incomingOnlineOrders } from './OnlineOrderInboxPanel';

const SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const ZONE_ID = parseEntityId<DeliveryZoneId>('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
const PROCESSING_ORDER_ID = '66666666-6666-4666-8666-666666666666';

function request(status: 'PENDING' | 'PROCESSING'): CachedOnlineOrderRequest {
  return {
    requestId: REQUEST_ID,
    onlineOrderNumber: 'ON-1234',
    shopId: SHOP_ID,
    status,
    catalogRevision: 'a'.repeat(64),
    fulfillmentPreference: 'DELIVERY',
    paymentPreference: 'CASH',
    customerName: 'Online Customer',
    normalizedPhone: '01012345678',
    deliveryAddress: 'Nasr City, Cairo',
    requestedShopId: SHOP_ID,
    deliveryZoneId: ZONE_ID,
    deliveryZoneName: 'Nasr City',
    deliveryFeeMinor: 3_000,
    deliveryMinimumOrderMinor: 15_000,
    deliveryFallbackUsed: false,
    trustedItems: [
      {
        productId: '77777777-7777-4777-8777-777777777777',
        productName: 'Double TUX',
        unitPriceMinor: 12_500,
        quantity: 2,
        modifiers: [
          {
            modifierId: '88888888-8888-4888-8888-888888888888',
            label: 'Extra Cheese',
            unitPriceMinor: 2_500,
            quantity: 1,
          },
        ],
        comboBeverage: {
          productId: '99999999-9999-4999-8999-999999999998',
          label: 'Cola',
        },
        note: 'Cut in half',
      },
    ],
    itemsSubtotalMinor: 30_000,
    orderNote: 'Call on arrival',
    createdAt: instant('2026-09-08T10:00:00.000Z'),
    processingOrderId: status === 'PROCESSING' ? PROCESSING_ORDER_ID : null,
    processingStartedAt: status === 'PROCESSING' ? instant('2026-09-08T10:05:00.000Z') : null,
    processingExpiresAt: status === 'PROCESSING' ? instant('2026-09-08T22:05:00.000Z') : null,
  };
}

describe('direct modern incoming order', () => {
  it('shows all customer intent and direct decision buttons before claiming', () => {
    const modern = {
      ...request('PENDING'),
      requestedTotalMinor: 33000,
      paymentAllocations: [{ method: 'CASH' as const, amountMinor: 33000 }],
    };
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [modern], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onReject={vi.fn()}
        onAccept={vi.fn()}
      />,
    );
    expect(html).toContain('Accept order');
    expect(html).toContain('Reject');
    expect(html).toContain('2 × Double TUX');
    expect(html).toContain('Nasr City, Cairo');
    expect(html).toContain('EGP 330.00');
    expect(html).not.toContain('>Review<');
  });
});
describe('OnlineOrderInboxPanel', () => {
  it('shows a PENDING web request as directly actionable without pretending it is already a POS order', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [request('PENDING')], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onReject={vi.fn()}
      />,
    );

    expect(html).toContain('Incoming web orders');
    expect(html).toContain('Online Customer');
    expect(html).toContain('ON-1234');
    expect(html).toContain('Delivery');
    expect(html).toContain('Cash requested');
    expect(html).toContain('Customer note: Call on arrival');
    expect(html).toContain('Reject');
    expect(html).toContain('Accept order');
    expect(html).not.toContain('>Review<');
    expect(html).not.toContain('In review');
    expect(html).not.toContain('Order #');
  });

  it('renders customer note as text, never executable markup, before decision', () => {
    const requestWithNote = {
      ...request('PENDING'),
      orderNote: 'من غير ملح\n<img src=x onerror=alert(1)> ',
    };
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [requestWithNote], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onReject={vi.fn()}
      />,
    );
    expect(html).toContain('من غير ملح\n&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
  });

  it('shows claimed incomplete request without allowing manual payment or fulfillment overrides', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [request('PROCESSING')], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onReject={vi.fn()}
        onAccept={vi.fn()}
      />,
    );

    expect(html).toContain('Waiting for decision');
    expect(html).toContain('Requested items');
    expect(html).toContain('2 × Double TUX');
    expect(html).toContain('1 × Extra Cheese');
    expect(html).toContain('Combo drink: Cola');
    expect(html).toContain('Item note: Cut in half');
    expect(html.indexOf('Requested items')).toBeLessThan(html.indexOf('Accept order'));
    expect(html.indexOf('Double TUX')).toBeLessThan(html.indexOf('Accept order'));
    expect(html).not.toContain('Close review');
    expect(html).toContain('Reject');
    expect(html).toContain('Accept order');
    expect(html).toContain('The original order details cannot be confirmed');
    expect(html).toContain('Delivery fee');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('current operator and business day');
  });

  it('keeps cached requests visible with an explicit remote-unavailable warning', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{
          requests: [request('PENDING')],
          syncState: 'REMOTE_UNAVAILABLE',
          errorMessage: 'Online orders could not refresh. Showing the saved inbox.',
        }}
        busyRequestId={null}
        onReject={vi.fn()}
      />,
    );

    expect(html).toContain('Refresh failed. Showing saved inbox.');
    expect(html).toContain('Online Customer');
  });
});

describe('compact incoming inbox summary', () => {
  it('states zero waiting once, provides retry for a saved inbox, and avoids a duplicate empty section', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{
          requests: [],
          syncState: 'REMOTE_UNAVAILABLE',
          errorMessage: 'Online orders could not refresh. Showing the saved inbox.',
        }}
        busyRequestId={null}
        onReject={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(html).toContain('0 waiting');
    expect(html).toContain('Refresh failed. Showing saved inbox.');
    expect(html).toContain('Retry');
    expect(html).not.toContain('No incoming web orders.');
    expect(html).not.toContain('0 in review');
    expect(html).not.toContain('REMOTE UNAVAILABLE');
  });
  it('counts both pending and processing decisions together and exposes all details', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{
          requests: [
            request('PENDING'),
            { ...request('PROCESSING'), requestId: '44444444-4444-4444-8444-444444444444' },
          ],
          syncState: 'SYNCED',
          errorMessage: null,
        }}
        busyRequestId={null}
        onReject={vi.fn()}
      />,
    );
    expect(html).toContain('2 waiting');
    expect(html).not.toContain('in review');
    expect(html).not.toContain('Review inbox');
    expect(html).toContain('Online Customer');
  });
});

it('counts only unresolved requests belonging to the active shop', () => {
  const two = [
    request('PENDING'),
    { ...request('PROCESSING'), requestId: '44444444-4444-4444-8444-444444444444' },
  ];
  const remote = {
    ...request('PENDING'),
    requestId: '55555555-5555-4555-8555-555555555555',
    shopId: parseEntityId<ShopId>('22222222-2222-4222-8222-222222222222'),
  };
  const snapshot = { requests: [...two, remote], syncState: 'SYNCED' as const, errorMessage: null };
  expect(incomingOnlineOrders(snapshot, new Set(), SHOP_ID)).toHaveLength(2);
  expect(
    incomingOnlineOrders(snapshot, new Set(two.map((item) => item.requestId)), SHOP_ID),
  ).toHaveLength(0);
});
