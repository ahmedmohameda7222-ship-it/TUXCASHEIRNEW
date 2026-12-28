import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import {
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
} from '@tux/domain';
import { applySqliteMigrations } from './migrations';
import { persistWriterEpoch, prepareWriterClose } from './primaryWriterJournal';
import {
  prepareManagedOnlineRejection,
  resolveManagedOnlineRejection,
  readPendingManagedOnlineRejections,
} from './primaryOnlineRejection';

it('retains unresolved rejection through restart, denies late acceptance/close, requires same exact authoritative recovery and never invents receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tux-primary-reject-'));
  const path = join(dir, 'ops.sqlite');
  let db = new DatabaseSync(path);
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const workerId = parseEntityId<WorkerId>(randomUUID());
  const requestId = randomUUID(),
    processingOrderId = randomUUID(),
    commandId = randomUUID();
  const intent = {
    ...scope,
    workerId,
    requestId,
    processingOrderId,
    commandId,
    reason: 'Unavailable',
  };
  const now = '2026-12-28T15:00:00.000Z';
  const claim = {
    requestId,
    processingOrderId,
    shopId: scope.shopId,
    status: 'PROCESSING',
    catalogRevision: 'a'.repeat(64),
    fulfillmentPreference: 'PICKUP',
    paymentPreference: 'CASH',
    requestedTotalMinor: 100,
    paymentAllocations: [{ method: 'CASH', amountMinor: 100 }],
    customerName: 'Fixture',
    normalizedPhone: '01012345678',
    deliveryAddress: null,
    requestedShopId: scope.shopId,
    deliveryZoneId: null,
    deliveryZoneName: null,
    deliveryFeeMinor: null,
    deliveryMinimumOrderMinor: null,
    deliveryFallbackUsed: false,
    trustedItems: [{}],
    itemsSubtotalMinor: 100,
    orderNote: null,
    createdAt: now,
    processingStartedAt: now,
    processingExpiresAt: '2026-12-28T22:00:00.000Z',
    processingDeviceId: scope.writerDeviceId,
    reservationOriginDeviceId: scope.writerDeviceId,
    onlineOrderNumber: 'ON-9',
  };
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
  };
  const attemptAccept = (i = intent) => {
    db.prepare(
      "INSERT INTO operations_writer_command_scope(singleton,shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest) VALUES(1,?,?,1,?,'LOCAL',?,?,'ACCEPT_ONLINE_ORDER',?)",
    ).run(
      scope.shopId,
      scope.businessDayId,
      randomUUID(),
      scope.writerDeviceId,
      workerId,
      'b'.repeat(64),
    );
    db.prepare(
      "INSERT INTO orders(id,shop_id,business_day_id,display_order_no,idempotency_key,status,source,operator_worker_id,created_at,total_minor,payload_json) VALUES(?,?,?,1,?,'ACTIVE','ONLINE',?,?,100,?)",
    ).run(i.processingOrderId, scope.shopId, scope.businessDayId, i.requestId, workerId, now, '{}');
    db.exec('DELETE FROM operations_writer_command_scope');
  };
  try {
    db.exec('PRAGMA foreign_keys=ON');
    applySqliteMigrations(db);
    tx(() => {
      db.prepare('INSERT INTO shops(id,name,active,payload_json) VALUES(?,?,1,?)').run(
        scope.shopId,
        'Test',
        '{}',
      );
      db.prepare('INSERT INTO devices(id,shop_id,label,active,payload_json) VALUES(?,?,?,1,?)').run(
        scope.writerDeviceId,
        scope.shopId,
        'Writer',
        '{}',
      );
      db.prepare(
        'INSERT INTO workers(id,shop_id,display_name,pin_hash,active,payload_json) VALUES(?,?,?,?,1,?)',
      ).run(workerId, scope.shopId, 'Test worker', 'fixture', '{}');
      db.prepare(
        "INSERT INTO business_days(id,shop_id,status,started_at,ended_at,started_by_worker_id,last_allocated_display_order_no,payload_json) VALUES(?,?,'OPEN',?,NULL,?,0,?)",
      ).run(scope.businessDayId, scope.shopId, now, workerId, '{}');
      persistWriterEpoch(db, scope);
      // Actual schema guard requires a journal scope for managed-day attendance.
      db.prepare(
        "INSERT INTO operations_writer_command_scope(singleton,shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest) VALUES(1,?,?,1,?,'LOCAL',?,?,'SIGN_IN',?)",
      ).run(
        scope.shopId,
        scope.businessDayId,
        randomUUID(),
        scope.writerDeviceId,
        workerId,
        'b'.repeat(64),
      );
      db.prepare(
        'INSERT INTO worker_sessions(id,shop_id,business_day_id,worker_id,started_at,ended_at,payload_json) VALUES(?,?,?,?,?,NULL,?)',
      ).run(randomUUID(), scope.shopId, scope.businessDayId, workerId, now, '{}');
      db.exec('DELETE FROM operations_writer_command_scope');
    });
    expect(() =>
      tx(() =>
        prepareManagedOnlineRejection(
          db,
          intent,
          { ...claim, processingDeviceId: randomUUID() },
          now,
        ),
      ),
    ).toThrow(/authority/i);
    expect(() =>
      tx(() =>
        prepareManagedOnlineRejection(
          db,
          { ...intent, workerId: parseEntityId<WorkerId>(randomUUID()) },
          claim,
          now,
        ),
      ),
    ).toThrow(/actor/i);
    // Existing local accepted order cannot be rejected even by the same actor.
    expect(() =>
      tx(() => {
        attemptAccept();
        prepareManagedOnlineRejection(db, intent, claim, now);
      }),
    ).toThrow(/locally accepted/i);
    expect(tx(() => prepareManagedOnlineRejection(db, intent, claim, now))).toMatchObject({
      state: 'PENDING',
    });
    expect(tx(() => readPendingManagedOnlineRejections(db, scope))).toHaveLength(1);
    expect(() => tx(() => prepareWriterClose(db, scope, randomUUID()))).toThrow(/rejection/i);
    expect(() => tx(() => attemptAccept())).toThrow(/rejection pending/i);
    db.close();
    db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON');
    expect(tx(() => prepareManagedOnlineRejection(db, intent, null, now))).toMatchObject({
      state: 'PENDING',
    });
    expect(() => tx(() => attemptAccept())).toThrow(/rejection pending/i);
    const proof = {
      schemaVersion: 1,
      ...intent,
      status: 'NOT_APPLIED',
      canonicalStatus: 'PROCESSING',
    };
    expect(() =>
      tx(() => resolveManagedOnlineRejection(db, intent, { ...proof, shopId: randomUUID() })),
    ).toThrow(/authority|identity|mismatch/i);
    expect(() =>
      tx(() => resolveManagedOnlineRejection(db, intent, { ...proof, commandId: randomUUID() })),
    ).toThrow(/authority|identity|mismatch/i);
    expect(() =>
      tx(() =>
        resolveManagedOnlineRejection(db, intent, { ...proof, canonicalStatus: 'ACCEPTED' }),
      ),
    ).toThrow(/authority|identity|mismatch/i);
    expect(() => tx(() => prepareWriterClose(db, scope, randomUUID()))).toThrow(/rejection/i);
    expect(tx(() => resolveManagedOnlineRejection(db, intent, proof))).toMatchObject({
      state: 'NOT_APPLIED',
    });
    expect(tx(() => prepareManagedOnlineRejection(db, intent, null, now))).toMatchObject({
      state: 'NOT_APPLIED',
    });
    expect(tx(() => resolveManagedOnlineRejection(db, intent, proof))).toMatchObject({
      state: 'NOT_APPLIED',
    });
    expect(() =>
      tx(() =>
        resolveManagedOnlineRejection(db, intent, {
          ...proof,
          status: 'REJECTED',
          canonicalStatus: 'REJECTED',
        }),
      ),
    ).toThrow(/conflict/i);
    expect(tx(() => readPendingManagedOnlineRejections(db, scope))).toHaveLength(0);
    // NOT_APPLIED frees the acceptance fence after exact canonical no-mutation proof.
    // Roll back the synthetic acceptance to continue testing a distinct rejection.
    expect(() =>
      tx(() => {
        attemptAccept();
        throw Error('fixture rollback after allowed acceptance');
      }),
    ).toThrow('fixture rollback after allowed acceptance');
    // A genuinely new rejection command after verified no-mutation is permitted.
    const next = { ...intent, commandId: randomUUID() };
    expect(tx(() => prepareManagedOnlineRejection(db, next, claim, now))).toMatchObject({
      state: 'PENDING',
    });
    expect(
      tx(() =>
        resolveManagedOnlineRejection(db, next, {
          schemaVersion: 1,
          ...next,
          status: 'REJECTED',
          canonicalStatus: 'REJECTED',
        }),
      ),
    ).toMatchObject({ state: 'ACKNOWLEDGED' });
    expect(() => tx(() => attemptAccept())).toThrow(/rejection pending/i);
    expect(() =>
      tx(() => prepareManagedOnlineRejection(db, { ...next, commandId: randomUUID() }, claim, now)),
    ).toThrow(/rejection/i);
    expect(tx(() => readPendingManagedOnlineRejections(db, scope))).toHaveLength(0);
    expect(
      (db.prepare('SELECT count(*) n FROM operations_writer_journal').get() as { n: number }).n,
    ).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM orders').get() as { n: number }).n).toBe(0);
    tx(() => prepareWriterClose(db, scope, randomUUID()));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
