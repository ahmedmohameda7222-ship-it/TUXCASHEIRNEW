import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  instant,
  moneyMinor,
  parseEntityId,
  markOnlinePickupReady,
  toOperationsSyncEnvelopeV1,
  operationsSyncPayloadJson,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type OrderId,
  type OrderSnapshot,
  type OrderTypeId,
  type OrderItemId,
  type ProductId,
  type PaymentId,
  type PaymentMethodId,
  type OutboxEventId,
} from '@tux/domain';
import { createPrimaryReadyBrokerHandler } from './primaryReadyBrokerHandler';
const stable = (v: unknown): string =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(stable).join(',')}]`
      : `{${Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
          .join(',')}}`;

it('derives actor scope only from verified token/device; server generates exact plan and digest, not client', async () => {
  const authUserId = randomUUID(),
    deviceId = parseEntityId<DeviceId>(randomUUID()),
    shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    commandId = randomUUID();
  const at = instant('2026-12-28T14:00:00.000Z');
  const order: OrderSnapshot = {
    id: parseEntityId<OrderId>(randomUUID()),
    shopId,
    businessDayId,
    displayOrderNo: 1,
    onlineOrderNumber: 'ON-1',
    displayOrderLabel: 'ON-1',
    idempotencyKey: randomUUID(),
    status: 'ACTIVE',
    source: 'ONLINE',
    operatorWorkerId: workerId,
    operatorName: 'Worker',
    createdAt: at,
    lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
    fulfillment: {
      behavior: 'TAKE_AWAY',
      orderTypeId: parseEntityId<OrderTypeId>(randomUUID()),
      orderTypeLabel: 'Pickup',
      delivery: null,
    },
    items: [
      {
        id: parseEntityId<OrderItemId>(randomUUID()),
        productId: parseEntityId<ProductId>(randomUUID()),
        productName: 'Burger',
        unitPriceMinor: moneyMinor(10000),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
      },
    ],
    orderNote: null,
    itemsSubtotalMinor: moneyMinor(10000),
    discountMinor: moneyMinor(0),
    deliveryFeeMinor: moneyMinor(0),
    totalMinor: moneyMinor(10000),
    payments: [
      {
        id: parseEntityId<PaymentId>(randomUUID()),
        method: {
          id: parseEntityId<PaymentMethodId>(randomUUID()),
          label: 'Cash',
          logicType: 'CASH',
        },
        allocatedMinor: moneyMinor(10000),
        receivedMinor: moneyMinor(10000),
        changeMinor: moneyMinor(0),
      },
    ],
  };
  const ready = markOnlinePickupReady(order, at),
    eventId = parseEntityId<OutboxEventId>(randomUUID());
  const envelope = {
    ...toOperationsSyncEnvelopeV1({
      id: eventId,
      shopId,
      businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      aggregateRevision: 1,
      eventType: 'ORDER_READY_FOR_PICKUP',
      idempotencyKey: randomUUID(),
      payloadVersion: 1,
      payload: operationsSyncPayloadJson({
        eventType: 'ORDER_READY_FOR_PICKUP',
        version: 1,
        order: ready,
        transition: {
          eventType: 'ORDER_READY_FOR_PICKUP',
          revision: 1,
          fromStatus: 'ACTIVE',
          toStatus: 'ACTIVE',
          at,
          workerId,
          workerName: 'Worker',
          reason: null,
          foodPrepared: null,
          stockRestored: null,
        },
        inventoryMovements: [],
        deliveryFailedExpense: null,
      }),
      createdAt: at,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      deliveredAt: null,
    }),
    writerProtocolVersion: 1,
    writerEpoch: 8,
    writerSequence: 2,
    writerDeviceId: deviceId,
    secondaryCommandId: commandId,
  };
  const authenticate = vi.fn(async (token: string) => (token === 'valid' ? authUserId : null));
  const claim = vi.fn(async (x: unknown) => {
      expect(x).toBeTruthy();
      return null;
    }),
    materialize = vi.fn(async (x: unknown) => {
      expect(x).toBeTruthy();
      return 'ACKNOWLEDGED' as const;
    });
  const handler = createPrimaryReadyBrokerHandler({ authenticate, claim, materialize });
  const send = (body: unknown, token = 'valid') =>
    handler(
      new Request('https://fixture/operations-multidevice', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tux-device-id': deviceId,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );
  const base = { dayId: businessDayId, epoch: 8 };
  expect((await send({ ...base, action: 'CLAIM_READY' }, 'bad')).status).toBe(401);
  expect((await send({ ...base, action: 'CLAIM_READY', workerId })).status).toBe(400);
  expect(claim).not.toHaveBeenCalled();
  expect(await (await send({ ...base, action: 'CLAIM_READY' })).json()).toBeNull();
  expect(claim).toHaveBeenCalledWith({ authUserId, deviceId, dayId: businessDayId, epoch: 8 });
  expect((await send({ ...base, action: 'MATERIALIZE_READY', envelope, plan: {} })).status).toBe(
    400,
  );
  expect(
    (
      await send({
        ...base,
        action: 'MATERIALIZE_READY',
        envelope: { ...envelope, writerDeviceId: randomUUID() },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await send({
        ...base,
        action: 'MATERIALIZE_READY',
        envelope: { ...envelope, aggregateRevision: 2 },
      })
    ).status,
  ).toBe(400);
  expect(materialize).not.toHaveBeenCalled();
  const digest = createHash('sha256').update(stable(envelope)).digest('hex');
  const response = await send({ ...base, action: 'MATERIALIZE_READY', envelope });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ACKNOWLEDGED', eventId, payloadDigest: digest });
  expect(materialize).toHaveBeenCalledWith(
    expect.objectContaining({
      authUserId,
      deviceId,
      dayId: businessDayId,
      epoch: 8,
      envelope,
      payloadDigest: digest,
      plan: expect.objectContaining({
        eventType: 'ORDER_READY_FOR_PICKUP',
        mutations: expect.arrayContaining([
          expect.objectContaining({ table: 'orders' }),
          expect.objectContaining({ table: 'order_status_events' }),
        ]),
      }),
    }),
  );
});
