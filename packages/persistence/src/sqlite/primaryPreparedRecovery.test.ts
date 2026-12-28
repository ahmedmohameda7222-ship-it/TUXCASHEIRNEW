import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  instant,
  parseEntityId,
  type ShopId,
  type DeviceId,
  type WorkerId,
  type BusinessDayId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SafeSqliteOperationsDatabase';
import { SqliteOrderDraftStore } from './SqliteOrderDraftStore';
import { fencePreparedEmptyDay } from './primaryPreparedRecovery';
import { primaryJournalGenesis } from './primaryWriterJournal';
async function fixture(
  work: (
    raw: DatabaseSync,
    scope: Parameters<typeof fencePreparedEmptyDay>[1],
    intent: Parameters<typeof fencePreparedEmptyDay>[2],
  ) => void,
) {
  const dir = await mkdtemp(join(tmpdir(), 'tux-prepared-recovery-')),
    file = join(dir, 'pos.sqlite');
  const db = new SqliteOperationsDatabase(file),
    drafts = new SqliteOrderDraftStore(file);
  let raw: DatabaseSync | undefined;
  try {
    const shopId = parseEntityId<ShopId>(randomUUID()),
      writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
      workerId = parseEntityId<WorkerId>(randomUUID()),
      businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
      scope = { shopId, writerDeviceId, businessDayId, writerEpoch: 8, activationId: randomUUID() },
      intent = {
        shopId,
        deviceId: writerDeviceId,
        workerId,
        activationId: scope.activationId,
        hydrationId: randomUUID(),
      };
    const at = instant('2026-12-27T13:00:00Z');
    await db.initialize();
    await drafts.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: shopId, name: 'Fixture', active: true });
      await tx.devices.put({ id: writerDeviceId, shopId, label: 'Fixture', active: true });
      await tx.workers.put({
        id: workerId,
        shopId,
        displayName: 'Fixture',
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
        paymentMethods: [],
        deliveryZones: [],
      });
    });
    await db.prepareLocalPrimaryOpen(intent);
    await db.hydratePreparedPrimaryOpen({
      ...scope,
      state: 'SERVER_PREPARED',
      workerId,
      configurationVersion: 1,
      startedAt: at,
      serverNow: instant('2026-12-28T04:01:00Z'),
      requiresPreviousDayClose: true,
    });
    raw = new DatabaseSync(file);
    raw.exec('BEGIN IMMEDIATE');
    work(raw, scope, intent);
    if (raw.isTransaction) raw.exec('COMMIT');
  } finally {
    if (raw?.isTransaction) raw.exec('ROLLBACK');
    raw?.close();
    await drafts.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
function preview(
  scope: Parameters<typeof fencePreparedEmptyDay>[1],
  intent: Parameters<typeof fencePreparedEmptyDay>[2],
): Parameters<typeof fencePreparedEmptyDay>[5] {
  return {
    state: 'PREPARED_EMPTY_RECONCILIATION_REQUIRED',
    shopId: scope.shopId,
    businessDayId: scope.businessDayId,
    writerEpoch: scope.writerEpoch,
    activationId: scope.activationId,
    hydrationId: intent.hydrationId,
    genesisDigest: primaryJournalGenesis(scope),
    requiredHighwater: 0,
    fingerprint: 'b'.repeat(64),
  };
}
it('actual SQLite exact empty prepared day fences zero journal and draft evidence, identical retry; never closes day', async () =>
  fixture((raw, scope, intent) => {
    const seal = randomUUID(),
      fence = randomUUID();
    const proof = fencePreparedEmptyDay(raw, scope, intent, seal, fence, preview(scope, intent));
    expect(proof.highwater).toBe(0);
    expect(proof.journalDigest).toBe(primaryJournalGenesis(scope));
    expect(proof.draftsResolved).toBe(true);
    expect(fencePreparedEmptyDay(raw, scope, intent, seal, fence, preview(scope, intent))).toEqual(
      proof,
    );
    expect(
      raw.prepare('select status from business_days where id=?').get(scope.businessDayId)?.status,
    ).toBe('OPEN');
    expect(() =>
      fencePreparedEmptyDay(raw, scope, intent, seal, randomUUID(), preview(scope, intent)),
    ).toThrow();
  }));
it('actual SQLite wrong hydration or unresolved initial attendance preserves open writer', async () =>
  fixture((raw, scope, intent) => {
    expect(() =>
      fencePreparedEmptyDay(
        raw,
        scope,
        { ...intent, hydrationId: randomUUID() },
        randomUUID(),
        randomUUID(),
        preview(scope, intent),
      ),
    ).toThrow();
    raw
      .prepare(
        'INSERT INTO operations_writer_initial_attendance_scope(singleton,shop_id,business_day_id,worker_id,worker_session_id,started_at) VALUES(1,?,?,?,?,?)',
      )
      .run(
        scope.shopId,
        scope.businessDayId,
        intent.workerId,
        randomUUID(),
        '2026-12-27T13:01:00.000Z',
      );
    expect(() =>
      fencePreparedEmptyDay(raw, scope, intent, randomUUID(), randomUUID(), preview(scope, intent)),
    ).toThrow();
    expect(
      raw
        .prepare('select state from operations_writer_state where business_day_id=?')
        .get(scope.businessDayId)?.state,
    ).toBe('OPEN');
  }));
