import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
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
} from '@tux/domain';
import { OperationsOrdersService, type VerifiedPrimaryPosPlacement } from './orders';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import { OperationsOrdersBoardService } from './ordersBoard';
it('typed secondary POS uses exact existing checkout, continuous POS indices, actor, stock reservation, tender and replay', async () => {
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
            name: 'Pickup',
            behavior: 'TAKE_AWAY',
            active: true,
            sortOrder: 0,
          },
        ],
        deliveryZones: [],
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

    const print=vi.fn(async()=>({ok:true as const}));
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
      { now: () => at, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
      {print},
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
    const make = (draft = makeDraft()): VerifiedPrimaryPosPlacement => ({
      ...scope,
      commandId: randomUUID(),
      kind: 'PLACE_ORDER',
      source: 'SECONDARY',
      requesterDeviceId,
      workerId: phoneWorker,
      input: JSON.parse(JSON.stringify({ draft })) as JsonValue,
      serverInputDigest: 'a'.repeat(64),
      expectedConfigurationVersion: 1,
      expectedOrderRevision: null,
    });
    const one = make();
    await expect(
      service.executeVerifiedPrimaryPosPlacement({ ...one, expectedConfigurationVersion: 2 }),
    ).rejects.toThrow(/stale/i);
    const first = await service.executeVerifiedPrimaryPosPlacement(one);
    expect(first).toMatchObject({
      status: 'COMMITTED_LOCALLY',
      outcome: { posOrderNumber: 1, displayOrderNo: 1, status: 'ACTIVE' },
    });
    await expect(db.readPendingSecondaryManagedWork(scope)).resolves.toMatchObject({
      kind: 'PLACE_ORDER',
      commandId: one.commandId,
    });
    await expect(db.readPendingSecondarySettlement(scope)).rejects.toThrow(/versioned transport/i);
    const replay = await service.executeVerifiedPrimaryPosPlacement(one);
    expect(replay).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: first.receipts,
      outcome: first.outcome,
    });
    await expect(
      service.executeVerifiedPrimaryPosPlacement({ ...one, commandId: randomUUID() }),
    ).rejects.toThrow(/different command/);
    const second = await service.executeVerifiedPrimaryPosPlacement(make());
    expect(second).toMatchObject({
      outcome: { posOrderNumber: 2, displayOrderNo: 2, status: 'ACTIVE' },
    });
    const localDraft=makeDraft();
    const local = {
      ...make(localDraft),
      commandId:localDraft.checkoutIntentKey,
      source: 'LOCAL' as const,
      requesterDeviceId: writerDeviceId,
      workerId,
      serverInputDigest: null,
    };
    const localCheckout=await service.placeVerifiedLocalPosOrder(local);
    expect(localCheckout).toMatchObject({ok:true,value:{order:{posOrderNumber:3},replayed:false}});
    expect(print).toHaveBeenCalledTimes(1);
    expect(await service.placeVerifiedLocalPosOrder(local)).toMatchObject({ok:true,value:{replayed:true,postCommitWarnings:['PRINT_STATUS_UNKNOWN','DRAFT_SCOPE_ADVANCED']}});
    expect(print).toHaveBeenCalledTimes(1);
    const localResult = await service.executeVerifiedPrimaryPosPlacement(local);
    expect(localResult.outcome).toMatchObject({ posOrderNumber: 3 });
    // Older secondary receipts cannot be bypassed to send a later local order.
    expect(await db.readPendingLocalPosWork(scope)).toBeNull();
    for (const receipt of [...first.receipts, ...second.receipts])
      await db.transaction((tx) =>
        tx.outbox.markDelivered(parseEntityId<OutboxEventId>(receipt.eventId), at),
      );
    expect(await db.readPendingLocalPosWork(scope)).toEqual({
      ...localResult.receipts[0],
      commandId: local.commandId,
      configurationVersion: 1,
      kind: 'PLACE_ORDER',
      expectedOrderRevision: null,
      input: local.input,
    });
    expect((await service.executeVerifiedPrimaryPosPlacement(local)).status).toBe(
      'REPLAYED_LOCALLY',
    );
    await expect(
      service.executeVerifiedPrimaryPosPlacement({ ...local, expectedConfigurationVersion: 2 }),
    ).rejects.toThrow(/identity/i);
    const balance = await db.transaction((tx) => tx.inventory.getBalance(itemId));
    expect(balance.availableMicros).toBe(0);
    const rejected = make();
    await expect(service.executeVerifiedPrimaryPosPlacement(rejected)).rejects.toMatchObject({
      name: 'VerifiedPrimaryPosRejectedError',
      reason: 'STOCK_UNAVAILABLE',
    });
    const proof = await db.recordPrimaryPosRejection(rejected, randomUUID(), 'STOCK_UNAVAILABLE');
    expect(await db.readPendingPrimaryRejection(scope)).toEqual(proof);
    await expect(
      db.recordPrimaryPosRejection(one, randomUUID(), 'STOCK_UNAVAILABLE'),
    ).rejects.toThrow(/economic command receipt/i);
    await expect(service.executeVerifiedPrimaryPosPlacement(rejected)).rejects.toThrow(
      /negative receipt/i,
    );
    expect((await db.transaction((tx) => tx.inventory.getBalance(itemId))).availableMicros).toBe(0);
    const orders = await db.transaction((tx) => tx.orders.listByBusinessDay(businessDayId));
    expect(orders).toHaveLength(3);
    expect(
      orders.every(
        (o) =>
          (o.operatorWorkerId === phoneWorker || o.operatorWorkerId === workerId) &&
          o.payments[0]?.allocatedMinor === 10000 &&
          o.payments[0]?.changeMinor === 5000,
      ),
    ).toBe(true);
    expect(await db.readPrimaryJournalEnvelope(first.receipts[0]!.eventId)).toMatchObject({
      writerSequence: 2,
      secondaryCommandId: one.commandId,
      eventType: 'ORDER_PLACED',
    });
    expect(await db.readPrimaryJournalEnvelope(second.receipts[0]!.eventId)).toMatchObject({
      writerSequence: 3,
      eventType: 'ORDER_PLACED',
    });
    await db.acknowledgePrimaryRejection(scope, proof);
    const board = new OperationsOrdersBoardService(
      db,
      {
        listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
        listActiveWorkers: async () => [],
        getOpenWorkerSession: async () => {
          throw Error('Must use trusted actor');
        },
        close: async () => {},
      },
      { now: () => at, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
    );
    const placed = orders.find((o) => o.operatorWorkerId === phoneWorker)!;
    const collection = {
      ...scope,
      kind: 'MARK_DONE' as const,
      source: 'SECONDARY' as const,
      requesterDeviceId,
      workerId: phoneWorker,
      commandId: randomUUID(),
      input: { orderId: placed.id },
      serverInputDigest: 'b'.repeat(64),
      expectedOrderRevision: 0,
      expectedConfigurationVersion: 1,
    };
    const completed = await board.executeVerifiedPrimaryDone(collection);
    expect(await board.executeVerifiedPrimaryDone(collection)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: completed.receipts,
    });
    const staleCollection={...collection,commandId:randomUUID()};
    await expect(board.executeVerifiedPrimaryDone(staleCollection)).rejects.toMatchObject({name:'VerifiedPrimaryPosRejectedError',reason:'VALIDATION_FAILED'});
    const staleProof=await db.recordPrimaryPosRejection(staleCollection,randomUUID(),'VALIDATION_FAILED');
    expect(await db.readPendingPrimaryRejection(scope)).toEqual(staleProof);
    await expect(board.executeVerifiedPrimaryDone(staleCollection)).rejects.toThrow(/negative receipt/i);
    await db.acknowledgePrimaryRejection(scope,staleProof);
    const actual = await db.transaction((tx) => tx.orders.getById(placed.id));
    expect(actual).toMatchObject({ status: 'DONE', payments: placed.payments });
    const consumed = await db.transaction((tx) => tx.inventory.listMovementsForOrder(placed.id));
    expect(consumed.filter((x) => x.movementType === 'ORDER_CONSUMPTION')).toHaveLength(1);
    expect(consumed.filter((x) => x.movementType === 'ORDER_RESERVATION')).toHaveLength(1);
    const canonical = consumed.find((x) => x.movementType === 'ORDER_CONSUMPTION')!;
    await db.transaction((tx) => tx.inventory.upsertCanonicalMovement(canonical));
    await expect(
      db.transaction((tx) =>
        tx.inventory.upsertCanonicalMovement({
          ...canonical,
          quantityDeltaMicros: stockQuantityMicros(canonical.quantityDeltaMicros - 1),
        }),
      ),
    ).rejects.toThrow(/conflicts with canonical evidence/);
    expect(
      await db.transaction((tx) => tx.inventory.listMovementsForOrder(placed.id)),
    ).toHaveLength(consumed.length);
    const localPlaced = orders.find((o) => o.operatorWorkerId === workerId)!;
    for (const receipt of [...localResult.receipts, ...completed.receipts])
      await db.transaction((tx) =>
        tx.outbox.markDelivered(parseEntityId<OutboxEventId>(receipt.eventId), at),
      );
    const localCompletion = {
      ...collection,
      commandId: randomUUID(),
      source: 'LOCAL' as const,
      requesterDeviceId: writerDeviceId,
      workerId,
      serverInputDigest: null,
      input: { orderId: localPlaced.id },
    };
    const localDone = await board.executeVerifiedPrimaryLocalPosDone(localCompletion);
    expect(await db.readPendingLocalPosWork(scope)).toEqual({
      ...localDone.receipts[0],
      commandId: localCompletion.commandId,
      configurationVersion: 1,
      kind: 'MARK_DONE',
      expectedOrderRevision: 0,
      input: localCompletion.input,
    });
    expect(await board.executeVerifiedPrimaryLocalPosDone(localCompletion)).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: localDone.receipts,
    });
    expect(await db.transaction((tx) => tx.orders.getById(localPlaced.id))).toMatchObject({
      status: 'DONE',
      payments: localPlaced.payments,
    });
    expect(
      (await db.transaction((tx) => tx.inventory.listMovementsForOrder(localPlaced.id))).filter(
        (x) => x.movementType === 'ORDER_CONSUMPTION',
      ),
    ).toHaveLength(1);
  } finally {
    await store.close();
    await db.close();
  }
});
