import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import {
  createOpenBusinessDay,
  instant,
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type WorkerSessionId,
  type OutboxEventId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SafeSqliteOperationsDatabase';
import { PrimaryPurchaseIntentStore } from './primaryPurchaseIntentStore';
const at = instant('2026-12-28T15:00:00.000Z');
it('persists offline draft and exact bound purchase identity without inventing inventory, rejects malformed/lost receipts, and preserves sync blocker across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tux-primary-purchase-')),
    file = join(dir, 'pos.sqlite');
  const db = new SqliteOperationsDatabase(file);
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    writerEpoch: 8,
    activationId: randomUUID(),
  };
  const workerId = parseEntityId<WorkerId>(randomUUID()),
    sessionId = parseEntityId<WorkerSessionId>(randomUUID());
  let store: PrimaryPurchaseIntentStore | undefined;
  try {
    await db.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: scope.shopId, name: 'TUX isolated', active: true });
      await tx.devices.put({
        id: scope.writerDeviceId,
        shopId: scope.shopId,
        label: 'Windows',
        active: true,
      });
      await tx.workers.put({
        id: workerId,
        shopId: scope.shopId,
        displayName: 'Cashier',
        pinHash: 'fixture',
        active: true,
      });
      await tx.businessDays.put(
        createOpenBusinessDay({
          id: scope.businessDayId,
          shopId: scope.shopId,
          startedAt: at,
          startedByWorkerId: workerId,
        }),
      );
    });
    await db.persistVerifiedWriterEpoch(scope);
    const session = {
      id: sessionId,
      shopId: scope.shopId,
      businessDayId: scope.businessDayId,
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
        requesterDeviceId: scope.writerDeviceId,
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
          shopId: scope.shopId,
          businessDayId: scope.businessDayId,
          aggregateType: 'WORKER_SESSION',
          aggregateId: sessionId,
          aggregateRevision: 0,
          eventType: 'WORKER_SIGNED_IN',
          idempotencyKey: 'fixture-sign-in:' + sessionId,
          payloadVersion: 1,
          payload: { eventType: 'WORKER_SIGNED_IN', version: 1, session, previousSession: null },
          createdAt: at,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        });
        return { sessionId };
      },
    );
    const item = randomUUID();
    let commandId = randomUUID();
    const draft = {
      ...scope,
      workerId,
      workerSessionId: sessionId,
      input: {
        commandId,
        supplierId: null,
        note: 'Beef',
        paidFrom: 'CASH' as const,
        lines: [
          {
            inventoryItemId: item,
            purchaseUnitLabel: 'g',
            quantityMicros: 150000000,
            unitCostMinor: 50,
          },
        ],
      },
      expectedUnitFactors: [{ inventoryItemId: item, factorMicros: 1000 }],
    };
    store = new PrimaryPurchaseIntentStore(file);
    await store.initialize();
    expect((await store.saveDraft(draft)).state).toBe('DRAFT');
    expect(await store.readBlocking(scope)).toMatchObject({ state: 'DRAFT' });
    await expect(store.bindForSubmission(scope, commandId)).rejects.toThrow(/drain|sync/i);
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(signIn.receipts[0]!.eventId), at),
    );
    let bound = await store.bindForSubmission(scope, commandId);
    expect(bound.state).toBe('SUBMISSION_PENDING');
    expect(bound.journalHighwater).toBe(1);
    expect(bound.journalDigest).toMatch(/^[a-f0-9]{64}$/);
    await expect(store.discardDraft(scope, commandId)).rejects.toThrow(/preserve|submission/i);
    await expect(
      store.saveDraft({ ...draft, input: { ...draft.input, note: 'changed' } }),
    ).rejects.toThrow(/identity/i);
    await store.close();
    store = new PrimaryPurchaseIntentStore(file);
    await store.initialize();
    expect(await store.bindForSubmission(scope, commandId)).toEqual(bound);
    const refusal = {
      status: 'SERVER_REJECTED',
      ok: false,
      code: 'purchase_unit_changed',
      shopId: scope.shopId,
      businessDayId: scope.businessDayId,
      writerEpoch: scope.writerEpoch,
      commandId,
      workerId,
      journalHighwater: bound.journalHighwater,
      journalDigest: bound.journalDigest,
    };
    await expect(
      store.recordServerRejection(scope, commandId, { ...refusal, commandId: randomUUID() }),
    ).rejects.toThrow(/receipt/i);
    expect((await store.recordServerRejection(scope, commandId, refusal)).state).toBe(
      'SERVER_REJECTED',
    );
    expect((await store.recordServerRejection(scope, commandId, refusal)).rejection).toEqual(
      refusal,
    );
    await expect(
      store.recordServerRejection(scope, commandId, { ...refusal, code: 'cash_account_required' }),
    ).rejects.toThrow(/immutable|conflict/i);
    expect(await store.readBlocking(scope)).toBeNull();
    commandId = randomUUID();
    await store.saveDraft({ ...draft, input: { ...draft.input, commandId } });
    bound = await store.bindForSubmission(scope, commandId);
    const receipt = {
      status: 'SERVER_COMMITTED_NEEDS_SYNC',
      shopId: scope.shopId,
      businessDayId: scope.businessDayId,
      writerEpoch: scope.writerEpoch,
      commandId,
      purchaseId: randomUUID(),
      workerId,
      journalHighwater: bound.journalHighwater,
      journalDigest: bound.journalDigest,
      totalMinor: 7500,
      paidFrom: 'CASH',
      movementIds: [randomUUID()],
      purchasePayments: { totalMinor: 7500, cashMinor: 7500 },
    };
    await expect(
      store.recordServerReceipt(scope, commandId, { ...receipt, totalMinor: 7501 }),
    ).rejects.toThrow(/receipt/i);
    expect((await store.readBlocking(scope))?.state).toBe('SUBMISSION_PENDING');
    expect((await store.recordServerReceipt(scope, commandId, receipt)).state).toBe(
      'SERVER_CONFIRMED',
    );
    expect((await store.recordServerReceipt(scope, commandId, receipt)).state).toBe(
      'SERVER_CONFIRMED',
    );
    await expect(
      store.recordServerReceipt(scope, commandId, { ...receipt, purchaseId: randomUUID() }),
    ).rejects.toThrow(/immutable|conflict/i);
    await expect(
      store.prepareSyncProof(scope, commandId, {
        shopId: scope.shopId,
        deviceId: scope.writerDeviceId,
        workerId,
        activationId: scope.activationId,
        hydrationId: randomUUID(),
      }),
    ).rejects.toThrow(/canonical|stock/i);
    await expect(store.confirmSync(scope, commandId, 'SYNC_CONFIRMED')).rejects.toThrow(/proof/i);
    const raw = new DatabaseSync(file);
    try {
      expect(raw.prepare('select count(*) as n from inventory_movements').get()).toMatchObject({
        n: 0,
      });
      expect(raw.prepare('select count(*) as n from expenses').get()).toMatchObject({ n: 0 });
      expect(
        raw.prepare('select count(*) as n from operations_writer_journal').get(),
      ).toMatchObject({ n: 1 });
    } finally {
      raw.close();
    }
    await store.close();
    store = new PrimaryPurchaseIntentStore(file);
    await store.initialize();
    expect(await store.readBlocking(scope)).toMatchObject({ state: 'SERVER_CONFIRMED', receipt });
  } finally {
    await store?.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
