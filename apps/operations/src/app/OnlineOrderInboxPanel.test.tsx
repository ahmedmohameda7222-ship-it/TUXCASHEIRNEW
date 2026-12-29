import { instant, parseEntityId, type DeliveryZoneId, type ShopId } from '@tux/domain';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OnlineOrderInboxPanel } from './OnlineOrderInboxPanel';

const SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const ZONE_ID = parseEntityId<DeliveryZoneId>('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
const PROCESSING_ORDER_ID = '66666666-6666-4666-8666-666666666666';

const acceptanceWorkspace = {
  businessDayId: '22222222-2222-4222-8222-222222222222',
  operator: { id: '99999999-9999-4999-8999-999999999999', displayName: 'Current Worker' },
  configuration: {
    orderTypes: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        shopId: SHOP_ID,
        name: 'Delivery',
        behavior: 'DELIVERY',
        active: true,
      },
    ],
    deliveryZones: [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        shopId: SHOP_ID,
        name: 'Nasr City',
        feeMinor: 3_000,
        active: true,
      },
    ],
    paymentMethods: [
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        shopId: SHOP_ID,
        displayName: 'Cash',
        logicType: 'CASH',
        active: true,
      },
    ],
  },
} as never;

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

describe('OnlineOrderInboxPanel', () => {
  it('shows a PENDING web request as reviewable without pretending it is already a POS order', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [request('PENDING')], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onClaim={vi.fn()}
        onRelease={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(html).toContain('Incoming web orders');
    expect(html).toContain('Online Customer');
    expect(html).toContain('ON-1234');
    expect(html).toContain('Delivery');
    expect(html).toContain('Cash requested');
    expect(html).toContain('Customer note: Call on arrival');
    expect(html).toContain('Review');
    expect(html).not.toContain('In review');
    expect(html).not.toContain('Order #');
  });

  it('renders customer note as text, never executable markup, before review', () => {
    const requestWithNote = {
      ...request('PENDING'),
      orderNote: 'من غير ملح\n<img src=x onerror=alert(1)> ',
    };
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [requestWithNote], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        onClaim={vi.fn()}
        onRelease={vi.fn()}
        onReject={vi.fn()}
      />,
    );
    expect(html).toContain('من غير ملح\n&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
  });

  it('shows PROCESSING authority, requested item details, controls, and missing authoritative facts before acceptance', () => {
    const html = renderToStaticMarkup(
      <OnlineOrderInboxPanel
        snapshot={{ requests: [request('PROCESSING')], syncState: 'SYNCED', errorMessage: null }}
        busyRequestId={null}
        acceptanceWorkspaces={{ [REQUEST_ID]: acceptanceWorkspace }}
        onClaim={vi.fn()}
        onRelease={vi.fn()}
        onReject={vi.fn()}
        onAccept={vi.fn()}
      />,
    );

    expect(html).toContain('In review');
    expect(html).toContain('Requested items');
    expect(html).toContain('2 × Double TUX');
    expect(html).toContain('1 × Extra Cheese');
    expect(html).toContain('Combo drink: Cola');
    expect(html).toContain('Item note: Cut in half');
    expect(html.indexOf('Requested items')).toBeLessThan(html.indexOf('Accept in POS'));
    expect(html.indexOf('Double TUX')).toBeLessThan(html.indexOf('Accept in POS'));
    expect(html).toContain('Close review');
    expect(html).toContain('Reject');
    expect(html).toContain('Accept in POS');
    expect(html).toContain('Confirm before accepting');
    expect(html).toContain('delivery zone and fee');
    expect(html).toContain('Payment method');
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
        onClaim={vi.fn()}
        onRelease={vi.fn()}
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
        onClaim={vi.fn()}
        onRelease={vi.fn()}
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
  it('reports pending separately from processing and exposes expandable details', () => {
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
        onClaim={vi.fn()}
        onRelease={vi.fn()}
        onReject={vi.fn()}
      />,
    );
    expect(html).toContain('1 waiting');
    expect(html).toContain('1 in review');
    expect(html).not.toContain('Review inbox');
    expect(html).toContain('Online Customer');
  });
});
