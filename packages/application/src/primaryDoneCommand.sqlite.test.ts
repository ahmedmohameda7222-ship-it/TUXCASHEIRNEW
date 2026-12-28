import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import {
  instant,
  moneyMinor,
  parseEntityId,
  createOpenBusinessDay,
  operationsSyncPayloadJson,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type OrderId,
  type OrderSnapshot,
  type OrderItemId,
  type ProductId,
  type OrderTypeId,
  type PaymentMethodId,
  type OutboxEventId,
} from '@tux/domain';
import { OperationsOrdersBoardService } from './ordersBoard';
import { ApplicationCommandCoordinator } from './commandCoordinator';

it('verified phone collects modern unpaid pickup exactly once, with immutable requested tender and strict revision/configuration', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID());
  const writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
    requesterDeviceId = parseEntityId<DeviceId>(randomUUID());
  const workerId = parseEntityId<WorkerId>(randomUUID()),
    phoneWorker = parseEntityId<WorkerId>(randomUUID());
  const scope = {
    shopId,
    businessDayId,
    writerDeviceId,
    writerEpoch: 8,
    activationId: randomUUID(),
  };
  const cashId = parseEntityId<PaymentMethodId>(randomUUID()),
    instapayId = parseEntityId<PaymentMethodId>(randomUUID());
  const at = instant('2026-12-28T14:00:00.000Z');
  const db = new SqliteOperationsDatabase(':memory:');
  try {
    await db.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: shopId, name: 'TUX isolated', active: true });
      await tx.devices.put({ id: writerDeviceId, shopId, label: 'Windows', active: true });
      await tx.workers.put({
        id: workerId,
        shopId,
        displayName: 'Cashier',
        pinHash: 'fixture',
        active: true,
      });
      await tx.workers.put({
        id: phoneWorker,
        shopId,
        displayName: 'Phone Operator',
        pinHash: 'fixture',
        active: true,
      });
      await tx.configuration.put({
        shopId,
        version: 1,
        updatedAt: at,
        categories: [],
        products: [],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        recipeLines: [],
        orderTypes: [],
        deliveryZones: [],
        paymentMethods: [
          {
            id: cashId,
            shopId,
            displayName: 'Cash',
            logicType: 'CASH',
            requiresReconciliation: true,
            active: true,
            sortOrder: 0,
          },
          {
            id: instapayId,
            shopId,
            displayName: 'InstaPay',
            logicType: 'DIGITAL',
            requiresReconciliation: true,
            active: true,
            sortOrder: 1,
          },
        ],
      });
      await tx.businessDays.put(
        createOpenBusinessDay({
          id: businessDayId,
          shopId,
          startedAt: at,
          startedByWorkerId: workerId,
        }),
      );
    });
    await db.persistVerifiedWriterEpoch(scope);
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
      operatorName: 'Cashier',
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
      payments: [],
      onlinePaymentIntent: {
        requestedTotalMinor: 10000,
        paymentPreference: 'MIXED',
        paymentAllocations: [
          { method: 'CASH', amountMinor: 4001 },
          { method: 'INSTAPAY', amountMinor: 5999 },
        ],
      },
      onlineCustomer: { name: 'Fixture', normalizedPhone: '01012345678' },
    };
    const placement = await db.executePrimaryCommand(
      {
        ...scope,
        kind: 'PLACE_ORDER',
        source: 'LOCAL',
        requesterDeviceId: writerDeviceId,
        workerId,
        commandId: randomUUID(),
        serverInputDigest: null,
        input: { orderId: order.id },
        expectedOrderRevision: null,
        expectedConfigurationVersion: 1,
      },
      async (tx) => {
        const day = (await tx.businessDays.getById(businessDayId))!;
        await tx.businessDays.put({ ...day, lastAllocatedDisplayOrderNo: 1 });
        await tx.orders.insert(order);
        await tx.outbox.append({
          id: parseEntityId<OutboxEventId>(randomUUID()),
          shopId,
          businessDayId,
          aggregateType: 'ORDER',
          aggregateId: order.id,
          aggregateRevision: 0,
          eventType: 'ORDER_PLACED',
          idempotencyKey: randomUUID(),
          payloadVersion: 1,
          payload: operationsSyncPayloadJson({
            eventType: 'ORDER_PLACED',
            version: 1,
            order,
            customerContactUpsert: null,
            inventoryMovements: [],
            configurationVersion: 1,
          }),
          createdAt: at,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        });
        return { orderId: order.id };
      },
    );
    expect(placement.receipts).toHaveLength(1);
    const board = new OperationsOrdersBoardService(
      db,
      {
        listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
        listActiveWorkers: async () => [],
        getOpenWorkerSession: async () => {
          throw Error(
            'Must never switch or inspect current local worker to execute remote command',
          );
        },
        close: async () => {},
      },
      { now: () => at, createUuid: randomUUID },
      new ApplicationCommandCoordinator(),
    );
    const command = {
      ...scope,
      kind: 'READY_FOR_PICKUP' as const,
      source: 'SECONDARY' as const,
      requesterDeviceId,
      workerId: phoneWorker,
      commandId: randomUUID(),
      serverInputDigest: 'a'.repeat(64),
      input: { orderId: order.id },
      expectedOrderRevision: 0,
      expectedConfigurationVersion: null,
    };
    await expect(
      board.executeVerifiedPrimaryReady({ ...command, expectedOrderRevision: 1 }),
    ).rejects.toThrow(/revision/i);
    await expect(
      board.executeVerifiedPrimaryReady({ ...command, input: { orderId: order.id, workerId } }),
    ).rejects.toThrow(/payload/i);
    expect(await db.transaction((tx) => tx.orders.getById(order.id))).toEqual(order);
    const [first, replay] = await Promise.all([
      board.executeVerifiedPrimaryReady(command),
      board.executeVerifiedPrimaryReady(command),
    ]);
    expect(first).toMatchObject({
      status: 'COMMITTED_LOCALLY',
      receipts: [{ writerSequence: 2 }],
      outcome: { orderId: order.id, revision: 1 },
    });
    expect(replay).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: first.receipts,
      outcome: first.outcome,
    });
    const wire = await db.readPrimaryJournalEnvelope(first.receipts[0]!.eventId);
    expect(wire).toMatchObject({
      secondaryCommandId: command.commandId,
      writerSequence: 2,
      payload: { transition: { workerId: phoneWorker, workerName: 'Phone Operator', revision: 1 } },
    });

    const done = {
      ...command,
      kind: 'MARK_DONE' as const,
      commandId: randomUUID(),
      expectedOrderRevision: 1,
      expectedConfigurationVersion: 1,
    };
    await expect(
      board.executeVerifiedPrimaryDone({ ...done, expectedConfigurationVersion: 2 }),
    ).rejects.toThrow(/configuration/i);
    await expect(
      board.executeVerifiedPrimaryDone({ ...done, expectedOrderRevision: 0 }),
    ).rejects.toThrow(/revision/i);
    await expect(
      board.executeVerifiedPrimaryDone({ ...done, input: { orderId: order.id, amountMinor: 1 } }),
    ).rejects.toThrow(/payload/i);
    expect(await db.transaction((tx) => tx.orders.getById(order.id))).toMatchObject({
      status: 'ACTIVE',
      payments: [],
    });
    const [settled, replayed] = await Promise.all([
      board.executeVerifiedPrimaryDone(done),
      board.executeVerifiedPrimaryDone(done),
    ]);
    expect(settled).toMatchObject({
      status: 'COMMITTED_LOCALLY',
      receipts: [{ writerSequence: 3 }],
      outcome: { orderId: order.id, revision: 2 },
    });
    expect(replayed).toMatchObject({
      status: 'REPLAYED_LOCALLY',
      receipts: settled.receipts,
      outcome: settled.outcome,
    });
    const wireDone = await db.readPrimaryJournalEnvelope(settled.receipts[0]!.eventId);
    expect(wireDone).toMatchObject({
      secondaryCommandId: done.commandId,
      eventType: 'ORDER_MARKED_DONE',
      payload: {
        transition: { workerId: phoneWorker, revision: 2 },
        order: {
          status: 'DONE',
          onlinePaymentIntent: order.onlinePaymentIntent,
          onlinePaymentSettlement: { workerId: phoneWorker },
          payments: [
            {
              method: { id: cashId, logicType: 'CASH' },
              allocatedMinor: 4001,
              receivedMinor: 4001,
              changeMinor: 0,
            },
            {
              method: { id: instapayId, logicType: 'DIGITAL' },
              allocatedMinor: 5999,
              receivedMinor: null,
              changeMinor: null,
            },
          ],
        },
      },
    });
    await expect(db.readPendingSecondarySettlement(scope)).rejects.toThrow(/predecessor/i);
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(placement.receipts[0]!.eventId), at),
    );
    expect(await db.readPendingSecondarySettlement(scope)).toEqual({
      kind: 'READY_FOR_PICKUP',
      commandId: command.commandId,
      ...first.receipts[0],
    });
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(first.receipts[0]!.eventId), at),
    );
    await expect(db.readPendingSecondaryReady(scope)).rejects.toThrow(/predecessor/i);
    expect(await db.readPendingSecondarySettlement(scope)).toEqual({
      kind: 'MARK_DONE',
      commandId: done.commandId,
      ...settled.receipts[0],
    });
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(settled.receipts[0]!.eventId), at),
    );
    expect(await db.readPendingSecondarySettlement(scope)).toBeNull();
    const stored = await db.transaction((tx) => tx.orders.getById(order.id));
    expect(stored).toMatchObject({
      status: 'DONE',
      payments: [{ allocatedMinor: 4001 }, { allocatedMinor: 5999 }],
      onlinePaymentSettlement: { workerId: phoneWorker },
    });
    await expect(
      board.executeVerifiedPrimaryDone({
        ...done,
        commandId: randomUUID(),
        expectedOrderRevision: 2,
      }),
    ).rejects.toThrow(/unpaid|collection/i);
    expect(await db.transaction((tx) => tx.orders.getById(order.id))).toEqual(stored);
  } finally {
    await db.close();
  }
});
