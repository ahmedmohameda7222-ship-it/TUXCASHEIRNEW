import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { SqliteOperationsDatabase, SqliteOrderDraftStore } from '@tux/persistence/sqlite';
import {
  createOpenBusinessDay,
  instant,
  moneyMinor,
  parseEntityId,
  stockQuantityMicros,
  type BusinessDayId,
  type DeviceId,
  type ShopId,
  type WorkerId,
  type ProductId,
  type MenuCategoryId,
  type OrderTypeId,
  type PaymentMethodId,
  type InventoryItemId,
  type InventoryMovementId,
  type DeliveryZoneId,
  type JsonValue,
  type OrderId,
  type WorkerSessionId,
  type OutboxEventId,
} from '@tux/domain';
import { OperationsOrdersService } from './orders';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import { OperationsOrdersBoardService } from './ordersBoard';
it('managed primary real SQLite accepts immutable online Delivery, settles exactly once, returns failed, cancels and preserves stock/actor/replay', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
    requesterDeviceId = parseEntityId<DeviceId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    phoneWorker = parseEntityId<WorkerId>(randomUUID()),
    productId = parseEntityId<ProductId>(randomUUID()),
    categoryId = parseEntityId<MenuCategoryId>(randomUUID()),
    orderTypeId = parseEntityId<OrderTypeId>(randomUUID()),
    cash = parseEntityId<PaymentMethodId>(randomUUID()),
    digital = parseEntityId<PaymentMethodId>(randomUUID()),
    itemId = parseEntityId<InventoryItemId>(randomUUID());
  const zoneId = parseEntityId<DeliveryZoneId>(randomUUID());
  const cancelReason = randomUUID(),
    returnReason = randomUUID();
  const at = instant('2026-12-28T15:00:00Z'),
    scope = { shopId, businessDayId, writerDeviceId, writerEpoch: 1, activationId: randomUUID() };
  const db = new SqliteOperationsDatabase(':memory:'),
    store = new SqliteOrderDraftStore(':memory:');
  try {
    await db.initialize();
    await store.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: shopId, name: 'TUX isolated', active: true });
      await tx.devices.put({ id: writerDeviceId, shopId, label: 'Primary', active: true });
      await tx.workers.put({
        id: workerId,
        shopId,
        displayName: 'Primary worker',
        pinHash: 'fixture',
        active: true,
      });
      await tx.workers.put({
        id: phoneWorker,
        shopId,
        displayName: 'Phone worker',
        pinHash: 'fixture',
        active: true,
      });
      await tx.businessDays.put(
        createOpenBusinessDay({
          id: businessDayId,
          shopId,
          startedAt: at,
          startedByWorkerId: workerId,
        }),
      );
      await tx.configuration.put({
        shopId,
        version: 1,
        updatedAt: at,
        categories: [{ id: categoryId, shopId, name: 'Burgers', active: true, sortOrder: 0 }],
        products: [
          {
            id: productId,
            shopId,
            categoryId,
            name: 'Burger',
            description: null,
            priceMinor: moneyMinor(10000),
            imageKey: null,
            active: true,
            soldOut: false,
            isCombo: false,
            sortOrder: 0,
          },
        ],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        recipeLines: [
          {
            shopId,
            productId,
            inventoryItemId: itemId,
            quantityMicros: stockQuantityMicros(1000000),
          },
        ],
        orderTypes: [
          {
            id: orderTypeId,
            shopId,
            name: 'Delivery',
            behavior: 'DELIVERY',
            active: true,
            sortOrder: 0,
          },
        ],
        // Current zone changed after the customer submitted. Immutable online fee wins.
        deliveryZones: [
          {
            id: zoneId,
            shopId,
            name: 'New zone label',
            feeMinor: moneyMinor(4000),
            active: false,
            sortOrder: 0,
          },
        ],
        reasonCodes: [
          {
            id: cancelReason,
            key: 'CUSTOMER_CANCELLED',
            family: 'CANCELLATION',
            label: 'Customer cancelled',
            active: true,
            version: 1,
            scope: 'SHOP',
          },
          {
            id: returnReason,
            key: 'DELIVERY_FAILED',
            family: 'REFUND_RETURN',
            label: 'Delivery failed',
            active: true,
            version: 1,
            scope: 'SHOP',
          },
        ],
        paymentMethods: [
          {
            id: cash,
            shopId,
            displayName: 'Cash',
            logicType: 'CASH',
            requiresReconciliation: true,
            active: true,
            sortOrder: 0,
          },
          {
            id: digital,
            shopId,
            displayName: 'InstaPay',
            logicType: 'DIGITAL',
            requiresReconciliation: true,
            active: true,
            sortOrder: 1,
          },
        ],
      });
      await tx.inventory.putItem({
        id: itemId,
        shopId,
        name: 'Beef',
        unitLabel: 'g',
        trackingMode: 'RECIPE_TRACKED',
        active: true,
      });
      await tx.inventory.appendMovement({
        id: parseEntityId<InventoryMovementId>(randomUUID()),
        shopId,
        businessDayId: null,
        itemId,
        movementType: 'ADMIN_ADJUSTMENT',
        quantityDeltaMicros: stockQuantityMicros(3000000),
        idempotencyKey: 'opening-stock',
        workerId: workerId,
        orderId: null,
        createdAt: at,
        compensatesMovementId: null,
      });
    });
    await db.persistVerifiedWriterEpoch(scope);

    const readModel = {
      listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
      listActiveWorkers: async () => [],
      getOpenWorkerSession: async () => {
        throw Error('Must use trusted command actor');
      },
      close: async () => {},
    };
    const orders = new OperationsOrdersService(
      db,
      readModel,
      store,
      { now: () => at, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
      { print: async () => ({ ok: true }) },
    );
    const board = new OperationsOrdersBoardService(
      db,
      readModel,
      { now: () => at, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
    );
    const make = (sequence: number, method: 'MIXED' | 'CASH' | 'INSTAPAY') => {
      const requestId = randomUUID(),
        processingOrderId = randomUUID();
      const request = {
        onlineOrderNumber: 'ON-' + sequence,
        requestId,
        shopId,
        status: 'PROCESSING',
        catalogRevision: 'a'.repeat(64),
        fulfillmentPreference: 'DELIVERY',
        paymentPreference: method,
        requestedTotalMinor: 12500,
        paymentAllocations:
          method === 'MIXED'
            ? [
                { method: 'CASH', amountMinor: 6000 },
                { method: 'INSTAPAY', amountMinor: 6500 },
              ]
            : [{ method, amountMinor: 12500 }],
        customerName: 'Test customer',
        normalizedPhone: '01012345678',
        deliveryAddress: 'Public Cairo fixture',
        requestedShopId: shopId,
        deliveryZoneId: zoneId,
        deliveryZoneName: 'Original zone label',
        deliveryFeeMinor: 2500,
        deliveryMinimumOrderMinor: 0,
        deliveryFallbackUsed: false,
        trustedItems: [
          {
            productId,
            productName: 'Burger',
            unitPriceMinor: 10000,
            quantity: 1,
            modifiers: [],
            comboBeverage: null,
            note: null,
          },
        ],
        itemsSubtotalMinor: 10000,
        orderNote: null,
        createdAt: at,
        processingOrderId,
        processingStartedAt: at,
        processingExpiresAt: instant('2026-12-28T22:00:00Z'),
        processingDeviceId: writerDeviceId,
        reservationOriginDeviceId: writerDeviceId,
      };
      const cmd = {
        ...scope,
        kind: 'ACCEPT_ONLINE_ORDER' as const,
        commandId: randomUUID(),
        source: 'SECONDARY' as const,
        requesterDeviceId,
        workerId: phoneWorker,
        input: { requestId, processingOrderId },
        serverInputDigest: 'a'.repeat(64),
        expectedOrderRevision: null,
        expectedConfigurationVersion: 1,
      };
      return { request, cmd };
    };
    const command = (
      kind: 'DISPATCH_DELIVERY' | 'MARK_DONE' | 'CANCEL_ORDER' | 'RETURN_DELIVERY',
      input: JsonValue,
      expectedOrderRevision: number,
    ) => ({
      ...scope,
      kind,
      commandId: randomUUID(),
      source: 'SECONDARY' as const,
      requesterDeviceId,
      workerId: phoneWorker,
      input,
      serverInputDigest: 'b'.repeat(64),
      expectedOrderRevision,
      expectedConfigurationVersion: 1,
    });
    const lookup = (id: string) =>
      db.transaction((tx) => tx.orders.getById(parseEntityId<OrderId>(id)));
    const a = make(91, 'MIXED');
    await expect(
      orders.executeVerifiedPrimaryOnlineAcceptance(
        { ...a.cmd, expectedConfigurationVersion: 2 },
        a.request,
      ),
    ).rejects.toThrow(/stale/i);
    await expect(
      orders.executeVerifiedPrimaryOnlineAcceptance(a.cmd, {
        ...a.request,
        reservationOriginDeviceId: requesterDeviceId,
      }),
    ).rejects.toThrow(/authority/i);
    const [placed, replay] = await Promise.all([
      orders.executeVerifiedPrimaryOnlineAcceptance(a.cmd, a.request),
      orders.executeVerifiedPrimaryOnlineAcceptance(a.cmd, a.request),
    ]);
    expect(placed.status).toBe('COMMITTED_LOCALLY');
    expect(replay).toMatchObject({ status: 'REPLAYED_LOCALLY', receipts: placed.receipts });
    expect(await orders.executeVerifiedPrimaryOnlineAcceptance(a.cmd, null)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: placed.receipts,
    });
    expect(await lookup(a.request.processingOrderId)).toMatchObject({
      source: 'ONLINE',
      status: 'ACTIVE',
      onlineOrderNumber: 'ON-91',
      operatorWorkerId: phoneWorker,
      totalMinor: 12500,
      payments: [],
      fulfillment: { delivery: { zoneLabel: 'Original zone label', finalFeeMinor: 2500 } },
    });
    const first = { orderId: a.request.processingOrderId };
    await expect(
      board.executeVerifiedPrimaryDeliveryTransition(command('MARK_DONE', first, 0)),
    ).rejects.toThrow(/dispatched/i);
    const dispatch = command('DISPATCH_DELIVERY', first, 0);
    const d = await board.executeVerifiedPrimaryDeliveryTransition(dispatch);
    expect(await board.executeVerifiedPrimaryDeliveryTransition(dispatch)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: d.receipts,
    });
    expect(await lookup(a.request.processingOrderId)).toMatchObject({
      payments: [],
      lifecycle: { revision: 1, dispatchedAt: at },
    });
    const collect = command('MARK_DONE', first, 1);
    const [g, h] = await Promise.all([
      board.executeVerifiedPrimaryDeliveryTransition(collect),
      board.executeVerifiedPrimaryDeliveryTransition(collect),
    ]);
    expect(h).toMatchObject({ status: 'REPLAYED_LOCALLY', receipts: g.receipts });
    expect(await lookup(a.request.processingOrderId)).toMatchObject({
      status: 'DONE',
      onlinePaymentSettlement: { workerId: phoneWorker },
      payments: [{ allocatedMinor: 6000 }, { allocatedMinor: 6500 }],
    });
    await expect(
      board.executeVerifiedPrimaryDeliveryTransition(command('MARK_DONE', first, 1)),
    ).rejects.toThrow(/revision/i);
    const returned = command(
      'RETURN_DELIVERY',
      { ...first, reasonCodeId: returnReason, note: 'Customer not present' },
      2,
    );
    const r = await board.executeVerifiedPrimaryDeliveryTransition(returned);
    expect(await board.executeVerifiedPrimaryDeliveryTransition(returned)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: r.receipts,
    });
    expect(await lookup(a.request.processingOrderId)).toMatchObject({
      status: 'RETURNED',
      payments: [{ allocatedMinor: 6000 }, { allocatedMinor: 6500 }],
      lifecycle: { revision: 3, returned: { workerId: phoneWorker, reason: 'Delivery failed' } },
    });
    const b = make(92, 'INSTAPAY');
    await orders.executeVerifiedPrimaryOnlineAcceptance(b.cmd, b.request);
    const bInput = { orderId: b.request.processingOrderId };
    await board.executeVerifiedPrimaryDeliveryTransition(command('DISPATCH_DELIVERY', bInput, 0));
    await board.executeVerifiedPrimaryDeliveryTransition(
      command('RETURN_DELIVERY', { ...bInput, reasonCodeId: returnReason, note: null }, 1),
    );
    expect(await lookup(b.request.processingOrderId)).toMatchObject({
      status: 'RETURNED',
      payments: [],
    });
    const c = make(93, 'CASH');
    await orders.executeVerifiedPrimaryOnlineAcceptance(c.cmd, c.request);
    const cancel = command(
      'CANCEL_ORDER',
      {
        orderId: c.request.processingOrderId,
        reasonCodeId: cancelReason,
        foodPrepared: false,
        note: null,
      },
      0,
    );
    await board.executeVerifiedPrimaryDeliveryTransition(cancel);
    expect(await lookup(c.request.processingOrderId)).toMatchObject({
      status: 'CANCELLED',
      payments: [],
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 1000000,
      reservedMicros: 0,
    });
    expect(await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId))).toHaveLength(
      2,
    );
    // Genuine managed order service cannot accept after rejection preparation,
    // even though the primary still possesses a previously valid cached claim.
    const session = {
      id: parseEntityId<WorkerSessionId>(randomUUID()),
      shopId,
      businessDayId,
      workerId,
      startedAt: at,
      endedAt: null,
    };
    await db.executePrimaryCommand(
      {
        ...scope,
        commandId: randomUUID(),
        kind: 'SIGN_IN',
        source: 'LOCAL',
        requesterDeviceId: writerDeviceId,
        workerId,
        input: { workerId },
        serverInputDigest: null,
        expectedOrderRevision: null,
        expectedConfigurationVersion: null,
      },
      async (tx) => {
        await tx.workerSessions.put(session);
        await tx.outbox.append({
          id: parseEntityId<OutboxEventId>(randomUUID()),
          shopId,
          businessDayId,
          aggregateType: 'WORKER_SESSION',
          aggregateId: session.id,
          aggregateRevision: 0,
          eventType: 'WORKER_SIGNED_IN',
          idempotencyKey: 'fixture-sign-in:' + session.id,
          payloadVersion: 1,
          payload: { eventType: 'WORKER_SIGNED_IN', version: 1, session, previousSession: null },
          createdAt: at,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        });
        return { sessionId: session.id };
      },
    );
    const future = make(94, 'CASH');
    const rejectIntent = {
      ...scope,
      commandId: randomUUID(),
      requestId: future.request.requestId,
      processingOrderId: future.request.processingOrderId,
      workerId,
      reason: 'Unavailable',
    };
    const pendingCount = (await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId)))
      .pendingCount;
    await expect(
      db.prepareManagedOnlineRejection(rejectIntent, future.request, at),
    ).resolves.toMatchObject({ state: 'PENDING' });
    await expect(
      orders.executeVerifiedPrimaryOnlineAcceptance(future.cmd, future.request),
    ).rejects.toThrow(/rejection pending/i);
    expect(await lookup(future.request.processingOrderId)).toBeNull();
    expect((await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).pendingCount).toBe(
      pendingCount,
    );
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 1000000,
      reservedMicros: 0,
    });
    await expect(db.preparePrimaryClose(scope, randomUUID())).rejects.toThrow(/rejection/i);
    await db.resolveManagedOnlineRejection(rejectIntent, {
      schemaVersion: 1,
      ...rejectIntent,
      status: 'REJECTED',
      canonicalStatus: 'REJECTED',
    });
    await expect(
      orders.executeVerifiedPrimaryOnlineAcceptance(future.cmd, future.request),
    ).rejects.toThrow(/rejection pending/i);
    expect(await lookup(future.request.processingOrderId)).toBeNull();
    expect((await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).pendingCount).toBe(
      pendingCount,
    );
    await expect(
      db.prepareManagedOnlineRejection(
        { ...rejectIntent, commandId: randomUUID() },
        future.request,
        at,
      ),
    ).rejects.toThrow(/rejection/i);
  } finally {
    await store.close();
    await db.close();
  }
});
