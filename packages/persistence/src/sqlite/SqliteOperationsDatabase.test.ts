import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  createOpenBusinessDay,
  instant,
  parseEntityId,
  parseSystemAccentColor,
  type BusinessDayId,
  type MenuCategoryId,
  type OperationsConfigurationSnapshot,
  type OutboxEvent,
  type OutboxEventId,
  type ProductId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SqliteOperationsDatabase';
import { createSqliteWorkerUiPreferencesRepository } from './SqliteWorkerUiPreferencesStore';
import { SQLITE_MIGRATIONS } from './migrations';

const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const workerId = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222222');
const secondWorkerId = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222223');
const categoryAId = parseEntityId<MenuCategoryId>('23222222-2222-4222-8222-222222222221');
const categoryBId = parseEntityId<MenuCategoryId>('23222222-2222-4222-8222-222222222222');
const productAId = parseEntityId<ProductId>('24222222-2222-4222-8222-222222222221');
const productBId = parseEntityId<ProductId>('24222222-2222-4222-8222-222222222222');
const businessDayId = parseEntityId<BusinessDayId>('33333333-3333-4333-8333-333333333333');
const outboxId = parseEntityId<OutboxEventId>('44444444-4444-4444-8444-444444444444');
const customAccent = parseSystemAccentColor('#1E3A8A');

async function seedFoundation(database: SqliteOperationsDatabase): Promise<void> {
  await database.transaction(async (transaction) => {
    await transaction.shops.put({ id: shopId, name: 'TUX Test Shop', active: true });
    await transaction.workers.put({
      id: workerId,
      shopId,
      displayName: 'Test Worker',
      pinHash: '$test-only-non-production-hash$',
      active: true,
    });
    await transaction.businessDays.put(
      createOpenBusinessDay({
        id: businessDayId,
        shopId,
        startedAt: instant('2026-08-17T13:00:00Z'),
        startedByWorkerId: workerId,
      }),
    );
  });
}

function configurationSnapshot(): OperationsConfigurationSnapshot {
  return {
    shopId,
    version: 1,
    updatedAt: instant('2026-08-17T12:00:00Z'),
    categories: [],
    products: [],
    modifiers: [],
    productModifierLinks: [],
    comboBeverageOptions: [],
    recipeLines: [],
    orderTypes: [],
    paymentMethods: [],
    deliveryZones: [],
  };
}

function preference(worker: WorkerId, serverVersion = 0) {
  return {
    shopId,
    workerId: worker,
    categoryOrder: [categoryBId, categoryAId],
    categoryAlignment: 'center' as const,
    productOrder: worker === secondWorkerId ? [productAId, productBId] : [productBId, productAId],
    accentColor: null,
    updatedAt: instant('2026-08-25T02:00:00.000Z'),
    serverVersion,
    syncState: 'DIRTY' as const,
  };
}

function outboxEvent(): OutboxEvent {
  return {
    id: outboxId,
    shopId,
    businessDayId,
    aggregateType: 'BUSINESS_DAY',
    aggregateId: businessDayId,
    aggregateRevision: 0,
    eventType: 'BUSINESS_DAY_STARTED',
    idempotencyKey: 'business-day-started-1',
    payloadVersion: 1,
    payload: { businessDayId },
    createdAt: instant('2026-08-17T13:00:00Z'),
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    deliveredAt: null,
  };
}

describe('SqliteOperationsDatabase', () => {
  it('requeues a previously delivered Business Day start after a canonical reset', async () => {
    const database = new SqliteOperationsDatabase(':memory:');
    await database.initialize();
    await seedFoundation(database);
    const dependent = {
      ...outboxEvent(),
      id: parseEntityId<OutboxEventId>('44444444-4444-4444-8444-444444444445'),
      eventType: 'WORKER_SIGNED_IN' as const,
      businessDayId: null,
      idempotencyKey: 'worker-signed-in-before-day-start',
      createdAt: instant('2026-08-17T12:59:59Z'),
    };
    await database.transaction(async (transaction) => {
      await transaction.outbox.append(outboxEvent());
      await transaction.outbox.append(dependent);
      await transaction.outbox.markDelivered(outboxId, instant('2026-08-17T13:01:00Z'));
    });

    await expect(
      database.transaction((transaction) =>
        transaction.outbox.recoverMissingBusinessDayStart(businessDayId),
      ),
    ).resolves.toBe('RECOVERED');
    expect(
      (
        await database.transaction((transaction) =>
          transaction.outbox.listPending(instant('2026-08-17T14:00:00Z'), 10, shopId),
        )
      ).map((event) => event.id),
    ).toEqual([outboxId, dependent.id]);
    const pending = await database.transaction((transaction) =>
      transaction.outbox.listPending(instant('2026-08-17T14:00:00Z'), 10, shopId),
    );
    expect(pending[0]?.createdAt).toBe(outboxEvent().createdAt);
    await database.close();
  });

  it('schedules a late reconstructed start before its exact dependency without changing the envelope timestamp', async () => {
    const database = new SqliteOperationsDatabase(':memory:');
    await database.initialize();
    await seedFoundation(database);
    const dependent = {
      ...outboxEvent(),
      id: parseEntityId<OutboxEventId>('44444444-4444-4444-8444-444444444446'),
      eventType: 'WORKER_SIGNED_IN' as const,
      idempotencyKey: 'worker-dependency',
      createdAt: instant('2026-08-17T12:59:59Z'),
    };
    try {
      await database.transaction(async (tx) => {
        await tx.outbox.append(dependent);
        await tx.outbox.append(outboxEvent());
        expect(await tx.outbox.recoverMissingBusinessDayStart(businessDayId)).toBe('RECOVERED');
      });
      const now = instant('2026-08-17T14:00:00Z');
      const pending = await database.transaction((tx) => tx.outbox.listPending(now, 10, shopId));
      expect(pending.map((event) => [event.id, event.createdAt])).toEqual([
        [outboxId, outboxEvent().createdAt],
        [dependent.id, dependent.createdAt],
      ]);
      await database.transaction((tx) =>
        tx.outbox.recordFailure(outboxId, 1, instant('2026-08-17T14:00:02Z'), 'offline'),
      );
      expect(await database.transaction((tx) => tx.outbox.listPending(now, 10, shopId))).toEqual(
        [],
      );
    } finally {
      await database.close();
    }
  });

  it('rolls back all writes when a transaction fails', async () => {
    const database = new SqliteOperationsDatabase(':memory:');
    await database.initialize();

    await expect(
      database.transaction(async (transaction) => {
        await transaction.shops.put({ id: shopId, name: 'TUX Test Shop', active: true });
        throw new Error('injected failure');
      }),
    ).rejects.toThrow('injected failure');

    const persisted = await database.transaction((transaction) =>
      transaction.shops.getById(shopId),
    );
    expect(persisted).toBeNull();
    await database.close();
  });

  it('persists configuration and pending outbox work across database restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tux-v2-'));
    const path = join(directory, 'operations.sqlite');

    const first = new SqliteOperationsDatabase(path);
    await first.initialize();
    await seedFoundation(first);
    await first.transaction(async (transaction) => {
      await transaction.configuration.put(configurationSnapshot());
      await transaction.outbox.append(outboxEvent());
    });
    await first.close();

    const second = new SqliteOperationsDatabase(path);
    await second.initialize();
    const result = await second.transaction(async (transaction) => ({
      configuration: await transaction.configuration.getForShop(shopId),
      pending: await transaction.outbox.listPending(instant('2026-08-17T14:00:00Z'), 10),
    }));

    expect(result.configuration?.version).toBe(1);
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]?.id).toBe(outboxId);
    await second.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('migrates version 7 worker preferences to nullable accent color at version 8', async () => {
    const database = new DatabaseSync(':memory:');
    try {
      for (const migration of SQLITE_MIGRATIONS.filter(({ version }) => version <= 7)) {
        database.exec(migration.sql);
      }
      database
        .prepare(
          `INSERT INTO worker_ui_preferences(
             shop_id, worker_id, category_order_json, category_alignment, product_order_json,
             updated_at, server_version, sync_state
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          shopId,
          workerId,
          JSON.stringify([categoryAId]),
          'right',
          JSON.stringify([productAId]),
          instant('2026-08-25T02:00:00.000Z'),
          3,
          'CLEAN',
        );

      const migration = SQLITE_MIGRATIONS.find(({ version }) => version === 8);
      expect(migration?.name).toBe('worker_ui_accent_color');
      database.exec(migration?.sql ?? '');

      const columns = database
        .prepare('PRAGMA table_info(worker_ui_preferences)')
        .all()
        .map((row) => String(row['name']));
      expect(columns).toContain('accent_color');
      await expect(
        createSqliteWorkerUiPreferencesRepository(database).get(shopId, workerId),
      ).resolves.toMatchObject({
        accentColor: null,
      });
    } finally {
      database.close();
    }
  });

  it('round-trips, upserts, isolates, and deletes worker UI preferences', async () => {
    const database = new SqliteOperationsDatabase(':memory:');
    await database.initialize();

    await expect(
      database.transaction((transaction) => transaction.workerUiPreferences.get(shopId, workerId)),
    ).resolves.toBeNull();

    await database.transaction((transaction) =>
      transaction.workerUiPreferences.put(preference(workerId)),
    );
    await expect(
      database.transaction((transaction) => transaction.workerUiPreferences.get(shopId, workerId)),
    ).resolves.toEqual(preference(workerId));

    const updated = {
      ...preference(workerId, 3),
      categoryOrder: [categoryAId],
      categoryAlignment: 'right' as const,
      productOrder: [productAId, productBId],
      accentColor: customAccent,
      syncState: 'CLEAN' as const,
    };
    await database.transaction(async (transaction) => {
      await transaction.workerUiPreferences.put(updated);
      await transaction.workerUiPreferences.put(preference(secondWorkerId, 1));
    });

    await expect(
      database.transaction((transaction) => transaction.workerUiPreferences.get(shopId, workerId)),
    ).resolves.toEqual(updated);
    await expect(
      database.transaction((transaction) =>
        transaction.workerUiPreferences.get(shopId, secondWorkerId),
      ),
    ).resolves.toEqual(preference(secondWorkerId, 1));

    await database.transaction((transaction) =>
      transaction.workerUiPreferences.delete(shopId, workerId),
    );
    await expect(
      database.transaction((transaction) => transaction.workerUiPreferences.get(shopId, workerId)),
    ).resolves.toBeNull();
    await expect(
      database.transaction((transaction) =>
        transaction.workerUiPreferences.get(shopId, secondWorkerId),
      ),
    ).resolves.toEqual(preference(secondWorkerId, 1));
    await database.close();
  });

  it('enforces one open Business Day per shop at the database boundary', async () => {
    const database = new SqliteOperationsDatabase(':memory:');
    await database.initialize();
    await seedFoundation(database);
    const secondBusinessDayId = parseEntityId<BusinessDayId>(
      '55555555-5555-4555-8555-555555555555',
    );

    await expect(
      database.transaction((transaction) =>
        transaction.businessDays.put(
          createOpenBusinessDay({
            id: secondBusinessDayId,
            shopId,
            startedAt: instant('2026-08-17T15:00:00Z'),
            startedByWorkerId: workerId,
          }),
        ),
      ),
    ).rejects.toThrow();
    await database.close();
  });
});
