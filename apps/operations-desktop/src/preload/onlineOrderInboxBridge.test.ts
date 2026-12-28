import type { OnlineOrderInboxSnapshot, RejectedOnlineOrderSnapshot } from '@tux/application';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  exposed: null as unknown,
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: unknown) => {
      harness.exposed = api;
    },
  },
  ipcRenderer: {
    invoke: harness.invoke,
    on: harness.on,
    removeListener: harness.removeListener,
  },
}));

const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const PROCESSING_ORDER_ID = '66666666-6666-4666-8666-666666666666';
const DEVICE_ID = '77777777-7777-4777-8777-777777777777';

const pendingRequest = {
  requestId: REQUEST_ID,
  shopId: SHOP_ID,
  status: 'PENDING',
  catalogRevision: 'a'.repeat(64),
  fulfillmentPreference: 'DELIVERY',
  paymentPreference: 'CASH',
  customerName: 'Online Customer',
  normalizedPhone: '01012345678',
  deliveryAddress: '12 Test Street',
  requestedShopId: SHOP_ID,
  deliveryZoneId: '55555555-5555-4555-8555-555555555556',
  deliveryZoneName: 'Test Zone',
  deliveryFeeMinor: 2_000,
  deliveryMinimumOrderMinor: 10_000,
  deliveryFallbackUsed: false,
  trustedItems: [{ productId: '55555555-5555-4555-8555-555555555555', quantity: 1 }],
  itemsSubtotalMinor: 12500,
  orderNote: null,
  createdAt: '2026-09-08T10:00:00.000Z',
  processingOrderId: null,
  processingStartedAt: null,
  processingExpiresAt: null,
} as const;

const processingRequest = {
  ...pendingRequest,
  status: 'PROCESSING',
  processingOrderId: PROCESSING_ORDER_ID,
  processingStartedAt: '2026-09-08T10:01:00.000Z',
  processingExpiresAt: '2026-09-08T10:11:00.000Z',
  processingDeviceId: DEVICE_ID,
  reservationOriginDeviceId: DEVICE_ID,
} as const;

const syncedSnapshot = {
  requests: [pendingRequest],
  syncState: 'SYNCED',
  errorMessage: null,
} as const;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  harness.exposed = null;
  await import('./index');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type OnlineOrdersApi = {
  readonly load: () => Promise<OnlineOrderInboxSnapshot>;
  readonly listRejected: () => Promise<RejectedOnlineOrderSnapshot>;
  readonly claim: (requestId: string) => Promise<CachedOnlineOrderRequest>;
  readonly release: (
    requestId: string,
    processingOrderId: string,
  ) => Promise<CachedOnlineOrderRequest>;
  readonly reject: (requestId: string, processingOrderId: string, reason: string) => Promise<void>;
  readonly subscribe: (listener: (snapshot: OnlineOrderInboxSnapshot) => void) => () => void;
};

function onlineOrdersApi(): OnlineOrdersApi {
  return (harness.exposed as { readonly onlineOrders?: OnlineOrdersApi })
    .onlineOrders as OnlineOrdersApi;
}

describe('desktop online-order inbox preload bridge', () => {
  it('exposes only the dedicated no-argument rejected history IPC and validates it again in preload', async () => {
    harness.invoke.mockResolvedValueOnce({ schemaVersion: 1, requests: [] });
    await expect(onlineOrdersApi().listRejected()).resolves.toEqual({
      schemaVersion: 1,
      requests: [],
    });
    expect(harness.invoke).toHaveBeenCalledExactlyOnceWith('tux:online-orders:list-rejected');
    harness.invoke.mockResolvedValueOnce({ schemaVersion: 1, requests: [], trackingToken: 'no' });
    await expect(onlineOrdersApi().listRejected()).rejects.toThrow(/Invalid rejected/);
  });

  it('uses explicit IPC channels for load, claim, release, reject, and validated notifications', async () => {
    harness.invoke.mockImplementation(async (channel: string) => {
      switch (channel) {
        case 'tux:online-orders:load':
          return syncedSnapshot;
        case 'tux:online-orders:claim':
          return processingRequest;
        case 'tux:online-orders:release':
          return pendingRequest;
        case 'tux:online-orders:reject':
          return undefined;
        default:
          throw new Error(`Unexpected IPC channel: ${channel}`);
      }
    });

    expect(await onlineOrdersApi().load()).toEqual(syncedSnapshot);
    expect(harness.invoke).toHaveBeenCalledWith('tux:online-orders:load');

    await expect(onlineOrdersApi().claim(REQUEST_ID)).resolves.toMatchObject({
      requestId: REQUEST_ID,
      status: 'PROCESSING',
    });
    expect(harness.invoke).toHaveBeenCalledWith('tux:online-orders:claim', {
      requestId: REQUEST_ID,
    });

    await expect(onlineOrdersApi().release(REQUEST_ID, PROCESSING_ORDER_ID)).resolves.toMatchObject(
      {
        requestId: REQUEST_ID,
        status: 'PENDING',
      },
    );
    expect(harness.invoke).toHaveBeenCalledWith('tux:online-orders:release', {
      requestId: REQUEST_ID,
      processingOrderId: PROCESSING_ORDER_ID,
    });

    await expect(
      onlineOrdersApi().reject(REQUEST_ID, PROCESSING_ORDER_ID, 'Customer cancelled'),
    ).resolves.toBeUndefined();
    expect(harness.invoke).toHaveBeenCalledWith('tux:online-orders:reject', {
      requestId: REQUEST_ID,
      processingOrderId: PROCESSING_ORDER_ID,
      reason: 'Customer cancelled',
    });

    const listener = vi.fn();
    const unsubscribe = onlineOrdersApi().subscribe(listener);
    expect(harness.on).toHaveBeenCalledTimes(1);
    expect(harness.on.mock.calls[0]?.[0]).toBe('tux:online-orders:changed');

    const wrapper = harness.on.mock.calls[0]?.[1] as (_event: unknown, value: unknown) => void;
    wrapper({}, syncedSnapshot);
    expect(listener).toHaveBeenCalledWith(syncedSnapshot);
    expect(() => wrapper({}, { requests: [], syncState: 'ONLINE', errorMessage: null })).toThrow(
      TypeError,
    );

    unsubscribe();
    expect(harness.removeListener).toHaveBeenCalledWith('tux:online-orders:changed', wrapper);
  });

  it('rejects malformed main-process response payloads before exposing them to the renderer', async () => {
    harness.invoke.mockResolvedValue({
      ...processingRequest,
      normalizedPhone: '+201012345678',
    });

    await expect(onlineOrdersApi().claim(REQUEST_ID)).rejects.toThrow(TypeError);
  });
});

it('keeps ordinary Mark Done IPC one argument and forwards explicit edited tender through the same narrow channel', async () => {
  const api = (
    harness.exposed as { ordersBoard: { markDone: (...args: unknown[]) => Promise<unknown> } }
  ).ordersBoard;
  const result = { ok: true, value: { id: PROCESSING_ORDER_ID, status: 'DONE' } };
  harness.invoke.mockResolvedValue(result);
  await expect(api.markDone(PROCESSING_ORDER_ID)).resolves.toEqual(result);
  const payment = {
    mode: 'SINGLE',
    methodId: '77777777-7777-4777-8777-777777777777',
    cashReceivedMinor: 15000,
  };
  await expect(api.markDone(PROCESSING_ORDER_ID, payment)).resolves.toEqual(result);
  expect(harness.invoke.mock.calls).toEqual([
    ['tux:orders-board:mark-done', PROCESSING_ORDER_ID],
    ['tux:orders-board:mark-done', PROCESSING_ORDER_ID, payment],
  ]);
});

it('preserves a validated modern customer payment intent and retains legacy v2 claims', async () => {
  const modern = {
    ...processingRequest,
    fulfillmentPreference: 'PICKUP',
    paymentPreference: 'MIXED',
    deliveryAddress: null,
    deliveryZoneId: null,
    deliveryZoneName: null,
    deliveryFeeMinor: null,
    deliveryMinimumOrderMinor: null,
    requestedTotalMinor: 12500,
    paymentAllocations: [
      { method: 'CASH', amountMinor: 5000 },
      { method: 'INSTAPAY', amountMinor: 7500 },
    ],
  };
  harness.invoke
    .mockResolvedValueOnce(modern)
    .mockResolvedValueOnce(processingRequest)
    .mockResolvedValueOnce({
      ...modern,
      paymentAllocations: [
        { method: 'CASH', amountMinor: 5000 },
        { method: 'INSTAPAY', amountMinor: 7499 },
      ],
    });
  await expect(onlineOrdersApi().claim(REQUEST_ID)).resolves.toMatchObject({
    requestedTotalMinor: 12500,
    paymentAllocations: modern.paymentAllocations,
    paymentPreference: 'MIXED',
  });
  const legacy = await onlineOrdersApi().claim(REQUEST_ID);
  expect(legacy).toMatchObject({ status: 'PROCESSING', paymentPreference: 'CASH' });
  expect(legacy).not.toHaveProperty('requestedTotalMinor');
  await expect(onlineOrdersApi().claim(REQUEST_ID)).rejects.toThrow(
    /Invalid online-order response/,
  );
});
