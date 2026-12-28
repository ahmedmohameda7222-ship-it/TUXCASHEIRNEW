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
  type DraftLineId,
  type WorkerSessionId,
  type OutboxEventId,
  type JsonValue,
  type OrderDraft,
  type OrderId,
} from '@tux/domain';
import { OperationsOrdersService } from './orders';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import { OperationsOrdersBoardService } from './ordersBoard';
it('managed primary local Ready, collection, POS cancel/undo/redo preserve real stock, tender and exact receipt replay', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    phoneWorker = parseEntityId<WorkerId>(randomUUID()),
    productId = parseEntityId<ProductId>(randomUUID()),
    categoryId = parseEntityId<MenuCategoryId>(randomUUID()),
    orderTypeId = parseEntityId<OrderTypeId>(randomUUID()),
    cash = parseEntityId<PaymentMethodId>(randomUUID()),
    digital = parseEntityId<PaymentMethodId>(randomUUID()),
    itemId = parseEntityId<InventoryItemId>(randomUUID());
  const cancelReason = randomUUID();
  const at = instant('2026-12-28T15:00:00Z'),
    scope = { shopId, businessDayId, writerDeviceId, writerEpoch: 1, activationId: randomUUID() };
  let current = at;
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
            name: 'Pickup',
            behavior: 'TAKE_AWAY',
            active: true,
            sortOrder: 0,
          },
        ],
        deliveryZones: [],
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
    // Existing verified writer cannot silently adopt historical attendance. Seed
    // a staged sign-in journal event and simulate its already-verified ACK.
    const session = {
      id: parseEntityId<WorkerSessionId>(randomUUID()),
      shopId,
      businessDayId,
      workerId,
      startedAt: at,
      endedAt: null,
    };
    const signIn = await db.executePrimaryCommand(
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
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(signIn.receipts[0]!.eventId), at),
    );

    const service = new OperationsOrdersService(
      db,
      {
        listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
        listActiveWorkers: async () => [],
        getOpenWorkerSession: async () => {
          throw Error('Must use trusted command actor');
        },
        close: async () => {},
      },
      store,
      { now: () => current, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
      { print: async () => ({ ok: true }) },
    );
    const makeDraft = (): OrderDraft => ({
      shopId,
      businessDayId,
      draftScopeId: 'managed-phone',
      revision: 0,
      updatedAt: at,
      checkoutIntentKey: randomUUID(),
      orderTypeId,
      lines: [
        {
          id: parseEntityId<DraftLineId>(randomUUID()),
          productId,
          productName: 'Burger',
          unitPriceMinor: moneyMinor(10000),
          quantity: 1,
          modifiers: [],
          comboBeverages: [],
          itemNote: null,
          addedSequence: 1,
        },
      ],
      orderNote: null,
      discountMinor: moneyMinor(0),
      payment: { mode: 'SINGLE', methodId: cash, cashReceivedMinor: moneyMinor(15000) },
      delivery: {
        displayPhone: '',
        normalizedPhone: '',
        customerName: '',
        address: '',
        zoneId: null,
        zoneLabel: '',
        configuredFeeMinor: moneyMinor(0),
        finalFeeMinor: moneyMinor(0),
      },
    });

    const board = new OperationsOrdersBoardService(
      db,
      {
        listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
        listActiveWorkers: async () => [],
        getOpenWorkerSession: async () => {
          throw Error('Use trusted primary actor');
        },
        close: async () => {},
      },
      { now: () => current, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
    );
    const cmd = (
      kind: 'READY_FOR_PICKUP' | 'MARK_DONE' | 'CANCEL_ORDER' | 'UNDO_DONE',
      input: JsonValue,
      revision: number,
    ) => ({
      ...scope,
      kind,
      input,
      commandId: randomUUID(),
      source: 'LOCAL' as const,
      requesterDeviceId: writerDeviceId,
      workerId,
      serverInputDigest: null,
      expectedOrderRevision: revision,
      expectedConfigurationVersion: kind === 'READY_FOR_PICKUP' ? null : 1,
    });
    const lookup = (id: string) =>
      db.transaction((tx) => tx.orders.getById(parseEntityId<OrderId>(id)));
    const reqId = randomUUID(),
      orderId = randomUUID();
    const claim = {
      onlineOrderNumber: 'ON-101',
      requestId: reqId,
      shopId,
      status: 'PROCESSING',
      catalogRevision: 'a'.repeat(64),
      fulfillmentPreference: 'PICKUP',
      paymentPreference: 'MIXED',
      requestedTotalMinor: 10000,
      paymentAllocations: [
        { method: 'CASH', amountMinor: 4001 },
        { method: 'INSTAPAY', amountMinor: 5999 },
      ],
      customerName: 'Fixture',
      normalizedPhone: '01012345678',
      deliveryAddress: null,
      requestedShopId: shopId,
      deliveryZoneId: null,
      deliveryZoneName: null,
      deliveryFeeMinor: null,
      deliveryMinimumOrderMinor: null,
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
      processingOrderId: orderId,
      processingStartedAt: at,
      processingExpiresAt: instant('2026-12-28T22:00:00Z'),
      processingDeviceId: writerDeviceId,
      reservationOriginDeviceId: writerDeviceId,
    };
    await service.executeVerifiedPrimaryOnlineAcceptance(
      {
        ...scope,
        commandId: randomUUID(),
        kind: 'ACCEPT_ONLINE_ORDER',
        source: 'LOCAL',
        requesterDeviceId: writerDeviceId,
        workerId,
        input: { requestId: reqId, processingOrderId: orderId },
        serverInputDigest: null,
        expectedOrderRevision: null,
        expectedConfigurationVersion: 1,
      },
      claim,
    );
    expect(await lookup(orderId)).toMatchObject({
      status: 'ACTIVE',
      payments: [],
      onlineOrderNumber: 'ON-101',
    });
    const ready = cmd('READY_FOR_PICKUP', { orderId }, 0);
    await expect(
      board.executeVerifiedPrimaryLocalOrderTransition({ ...ready, workerId: phoneWorker }),
    ).rejects.toThrow(/attendance/i);
    await expect(
      board.executeVerifiedPrimaryLocalOrderTransition({ ...ready, expectedOrderRevision: 1 }),
    ).rejects.toThrow(/revision/i);
    await expect(
      board.executeVerifiedPrimaryLocalOrderTransition(cmd('MARK_DONE', { orderId }, 0)),
    ).rejects.toThrow(/ready/i);
    const [r, rr] = await Promise.all([
      board.executeVerifiedPrimaryLocalOrderTransition(ready),
      board.executeVerifiedPrimaryLocalOrderTransition(ready),
    ]);
    expect(rr).toMatchObject({ status: 'REPLAYED_LOCALLY', receipts: r.receipts });
    expect(await lookup(orderId)).toMatchObject({
      status: 'ACTIVE',
      lifecycle: { revision: 1, readyForPickupAt: at },
      payments: [],
    });
    const done = cmd('MARK_DONE', { orderId }, 1);
    await expect(
      board.executeVerifiedPrimaryLocalOrderTransition({
        ...done,
        expectedConfigurationVersion: 2,
      }),
    ).rejects.toThrow(/configuration/i);
    const [d, dd] = await Promise.all([
      board.executeVerifiedPrimaryLocalOrderTransition(done),
      board.executeVerifiedPrimaryLocalOrderTransition(done),
    ]);
    expect(dd).toMatchObject({ status: 'REPLAYED_LOCALLY', receipts: d.receipts });
    expect(await lookup(orderId)).toMatchObject({
      status: 'DONE',
      onlinePaymentSettlement: { workerId },
      payments: [{ allocatedMinor: 4001 }, { allocatedMinor: 5999 }],
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 2000000,
      reservedMicros: 0,
    });
    const posPlace = async () => {
      const draft = makeDraft();
      const p = await service.executeVerifiedPrimaryPosPlacement({
        ...scope,
        commandId: randomUUID(),
        kind: 'PLACE_ORDER',
        source: 'LOCAL',
        requesterDeviceId: writerDeviceId,
        workerId,
        input: JSON.parse(JSON.stringify({ draft })) as JsonValue,
        serverInputDigest: null,
        expectedOrderRevision: null,
        expectedConfigurationVersion: 1,
      });
      return (p.outcome as { orderId: string }).orderId;
    };
    const cancelled = await posPlace();
    const cancel = cmd(
      'CANCEL_ORDER',
      { orderId: cancelled, reasonCodeId: cancelReason, foodPrepared: false, note: null },
      0,
    );
    const c = await board.executeVerifiedPrimaryLocalOrderTransition(cancel);
    expect(await board.executeVerifiedPrimaryLocalOrderTransition(cancel)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: c.receipts,
    });
    expect(await lookup(cancelled)).toMatchObject({
      status: 'CANCELLED',
      lifecycle: { cancellation: { reason: 'Customer cancelled', stockRestored: true, workerId } },
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 2000000,
      reservedMicros: 0,
    });
    const redo = await posPlace();
    const p0 = {
      ...cmd('MARK_DONE', { orderId: redo }, 0),
      kind: 'MARK_DONE' as const,
      expectedConfigurationVersion: 1,
    };
    await board.executeVerifiedPrimaryLocalPosDone(p0);
    const paid = (await lookup(redo))!.payments;
    const undo = cmd('UNDO_DONE', { orderId: redo }, 1);
    current = instant('2026-12-28T15:00:09Z');
    await expect(board.executeVerifiedPrimaryLocalOrderTransition(undo)).rejects.toThrow(/window/i);
    current = instant('2026-12-28T15:00:03Z');
    const u = await board.executeVerifiedPrimaryLocalOrderTransition(undo);
    expect(await board.executeVerifiedPrimaryLocalOrderTransition(undo)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: u.receipts,
    });
    expect(await lookup(redo)).toMatchObject({
      status: 'ACTIVE',
      payments: paid,
      lifecycle: { revision: 2, doneAt: null },
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 1000000,
      reservedMicros: 1000000,
    });
    const p2 = {
      ...cmd('MARK_DONE', { orderId: redo }, 2),
      kind: 'MARK_DONE' as const,
      expectedConfigurationVersion: 1,
    };
    await board.executeVerifiedPrimaryLocalPosDone(p2);
    expect(await lookup(redo)).toMatchObject({
      status: 'DONE',
      payments: paid,
      lifecycle: { revision: 3 },
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 1000000,
      reservedMicros: 0,
    });
    const movements = await db.transaction((tx) =>
      tx.inventory.listMovementsForOrder(parseEntityId<OrderId>(redo)),
    );
    expect(movements.filter((x) => x.movementType === 'ORDER_CONSUMPTION')).toHaveLength(2);
    expect(movements.filter((x) => x.movementType === 'ORDER_CONSUMPTION_REVERSAL')).toHaveLength(
      1,
    );
    const cancelledOnlineId = randomUUID(),
      cancelledReqId = randomUUID();
    await service.executeVerifiedPrimaryOnlineAcceptance(
      {
        ...scope,
        commandId: randomUUID(),
        kind: 'ACCEPT_ONLINE_ORDER',
        source: 'LOCAL',
        requesterDeviceId: writerDeviceId,
        workerId,
        input: { requestId: cancelledReqId, processingOrderId: cancelledOnlineId },
        serverInputDigest: null,
        expectedOrderRevision: null,
        expectedConfigurationVersion: 1,
      },
      {
        ...claim,
        onlineOrderNumber: 'ON-102',
        requestId: cancelledReqId,
        processingOrderId: cancelledOnlineId,
      },
    );
    await board.executeVerifiedPrimaryLocalOrderTransition(
      cmd('READY_FOR_PICKUP', { orderId: cancelledOnlineId }, 0),
    );
    const cancelPickup = cmd(
      'CANCEL_ORDER',
      {
        orderId: cancelledOnlineId,
        reasonCodeId: cancelReason,
        foodPrepared: true,
        note: 'Customer not present',
      },
      1,
    );
    const cp = await board.executeVerifiedPrimaryLocalOrderTransition(cancelPickup);
    expect(await board.executeVerifiedPrimaryLocalOrderTransition(cancelPickup)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: cp.receipts,
    });
    expect(await lookup(cancelledOnlineId)).toMatchObject({
      status: 'CANCELLED',
      payments: [],
      lifecycle: {
        revision: 2,
        cancellation: { reason: 'Customer cancelled', foodPrepared: true, stockRestored: false },
      },
    });
    expect(await db.transaction((tx) => tx.inventory.getBalance(itemId))).toMatchObject({
      availableMicros: 0,
      reservedMicros: 0,
    });
  } finally {
    await store.close();
    await db.close();
  }
});
