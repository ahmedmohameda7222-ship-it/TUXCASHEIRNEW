import { withSqliteFileWrite } from './sqliteWriteQueue';
import { appendSqliteOutbox } from './appendSqliteOutbox';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import type {
  AuditEvent,
  BusinessDay,
  BusinessDayId,
  CustomerContact,
  Device,
  DeviceId,
  Expense,
  InventoryItem,
  InventoryMovement,
  JsonValue,
  OperationsConfigurationSnapshot,
  OrderId,
  OrderSnapshot,
  OutboxEvent,
  OutboxEventId,
  Reconciliation,
  Shop,
  ShopId,
  Worker,
  WorkerId,
  WorkerSession,
} from '@tux/domain';
import { moneyMinor, parseEntityId, toExpenseLedgerRecord, type Instant } from '@tux/domain';
import {
  OUTBOX_MAX_RETRY_DELAY_MS,
  type OperationsDatabase,
  type OperationsTransaction,
} from '../contracts';
import { applySqliteMigrations } from './migrations';
import { importCanonicalManagedClose, type CanonicalManagedClose } from './primaryManagedClose';
import {
  prepareManagedOnlineRejection,
  resolveManagedOnlineRejection,
  readPendingManagedOnlineRejections,
  type ManagedOnlineRejectionIntent,
} from './primaryOnlineRejection';
import { fencePreparedEmptyDay, type PreparedEmptyServerPreview } from './primaryPreparedRecovery';
import {persistPreparedActivationProof,importCanonicalPrimaryActivation,prepareLocalPrimaryActivationIntent,readPendingPrimaryActivation,markPrimaryActivationStale,readCanonicalPrimaryActivation,type LocalActivationIntent,type PreparedActivationProof,type CanonicalPrimaryActivation} from './primaryActivation';
import {preparePreparedRecoveryIntent,readPreparedRecoveryIntent,acknowledgePreparedRecoveryIntent,type PreparedRecoveryCount} from './primaryPreparedRecoveryIntent';
import {
  assertLegacyOutboxReadable,
  beginPrimaryCommand,
  finishPrimaryCommand,
  persistWriterEpoch,
  readVerifiedWriterState,
  prepareWriterClose,
  fenceWriter,
  fenceWriterForRemoteClose,
  readJournalProof,
  readPrimaryEnvelope,
  readPendingSecondaryReady,
  readPendingSecondarySettlement,
  readPendingSecondaryManagedWork,
  readPendingLocalPosWork,
  readPendingLocalTypedWork,
  recordPrimaryPosRejection,
  readPendingPrimaryRejection,
  acknowledgePrimaryRejection,
  type PrimaryNegativeReceipt,
  type PrimaryPosRejectionReason,
  type VerifiedWriterEpoch,
  type VerifiedPrimaryCommand,
  type PrimaryCommandOutcome,
  type LocalJournalFence,
  type StrictRemoteCloseProof,
  type PrimaryJournalEnvelope,
} from './primaryWriterJournal';
import {
  prepareLocalPrimaryOpen,
  readManagedOpeningCheckpoint,
  hydratePreparedPrimaryOpen,
  type LocalOpeningIntent,
  type ServerPreparedOpening,
} from './primaryOpenPreparation';
import {
  readPreparedLocalStockBaseline,
  type LocalStockBaselineProof,
} from './primaryStockBaseline';
import {
  prepareInitialAttendanceRequest,
  markInitialAttendanceRequestStale,
  hydratePreparedInitialAttendance,
  type InitialAttendanceRequest,
  type PreparedInitialAttendance,
} from './primaryInitialAttendance';
import {
  persistPrimaryClockAnchor,
  readPrimaryClockAnchor,
  type DurablePrimaryClockAnchor,
} from './primaryClockAnchor';
import { createSqliteWorkerUiPreferencesRepository } from './SqliteWorkerUiPreferencesStore';

function sqliteFileExists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function assertNoOrphanedRecoveryFiles(file: string): void {
  if (file === ':memory:' || sqliteFileExists(file)) return;
  if (['-journal', '-wal', '-shm'].some((suffix) => sqliteFileExists(file + suffix))) {
    throw new Error('Local database recovery files exist but the main database is missing.');
  }
}

function serialize(value: unknown): string {
  return JSON.stringify(value);
}

function parsePayload<Value>(row: unknown): Value | null {
  if (row === undefined) return null;
  if (typeof row !== 'object' || row === null || !('payload_json' in row)) {
    throw new Error('SQLite row is missing payload_json.');
  }
  const payload = (row as { payload_json: unknown }).payload_json;
  if (typeof payload !== 'string') throw new Error('SQLite payload_json must be text.');
  return JSON.parse(payload) as Value;
}

function parseOutboxPayload(row: unknown): OutboxEvent | null {
  const event = parsePayload<OutboxEvent & { readonly aggregateRevision?: number | null }>(row);
  if (event === null) return null;
  if (typeof row !== 'object' || row === null || !('aggregate_revision' in row)) {
    return { ...event, aggregateRevision: event.aggregateRevision ?? null };
  }
  const rawRevision = (row as { readonly aggregate_revision: unknown }).aggregate_revision;
  const aggregateRevision =
    rawRevision === null || rawRevision === undefined ? null : Number(rawRevision);
  if (
    aggregateRevision !== null &&
    (!Number.isSafeInteger(aggregateRevision) || aggregateRevision < 0)
  ) {
    throw new Error('SQLite outbox aggregate_revision is invalid.');
  }
  return { ...event, aggregateRevision };
}

function createTransaction(database: DatabaseSync): OperationsTransaction {
  return {
    shops: {
      async getById(id: ShopId) {
        return parsePayload<Shop>(
          database.prepare('SELECT payload_json FROM shops WHERE id = ?').get(id),
        );
      },
      async put(shop: Shop) {
        database
          .prepare(
            `INSERT INTO shops(id, name, active, payload_json) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, active = excluded.active, payload_json = excluded.payload_json`,
          )
          .run(shop.id, shop.name, shop.active ? 1 : 0, serialize(shop));
      },
    },
    devices: {
      async getById(id: DeviceId) {
        return parsePayload<Device>(
          database.prepare('SELECT payload_json FROM devices WHERE id = ?').get(id),
        );
      },
      async put(device: Device) {
        database
          .prepare(
            `INSERT INTO devices(id, shop_id, label, active, payload_json) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET label = excluded.label, active = excluded.active, payload_json = excluded.payload_json`,
          )
          .run(device.id, device.shopId, device.label, device.active ? 1 : 0, serialize(device));
      },
    },
    workers: {
      async getById(id: WorkerId) {
        return parsePayload<Worker>(
          database.prepare('SELECT payload_json FROM workers WHERE id = ?').get(id),
        );
      },
      async put(worker: Worker) {
        database
          .prepare(
            `INSERT INTO workers(id, shop_id, display_name, pin_hash, active, payload_json) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, pin_hash = excluded.pin_hash, active = excluded.active, payload_json = excluded.payload_json`,
          )
          .run(
            worker.id,
            worker.shopId,
            worker.displayName,
            worker.pinHash,
            worker.active ? 1 : 0,
            serialize(worker),
          );
      },
    },
    workerSessions: {
      async listByBusinessDay(id) {
        return database
          .prepare('SELECT payload_json FROM worker_sessions WHERE business_day_id=?')
          .all(id)
          .map((row) => parsePayload<WorkerSession>(row))
          .filter((v): v is WorkerSession => v !== null);
      },
      async put(session: WorkerSession) {
        database
          .prepare(
            `INSERT INTO worker_sessions(id, shop_id, business_day_id, worker_id, started_at, ended_at, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET ended_at = excluded.ended_at, payload_json = excluded.payload_json`,
          )
          .run(
            session.id,
            session.shopId,
            session.businessDayId,
            session.workerId,
            session.startedAt,
            session.endedAt,
            serialize(session),
          );
      },
    },
    workerUiPreferences: createSqliteWorkerUiPreferencesRepository(database),
    configuration: {
      async getForShop(shopId: ShopId) {
        return parsePayload<OperationsConfigurationSnapshot>(
          database
            .prepare('SELECT payload_json FROM configuration_snapshots WHERE shop_id = ?')
            .get(shopId),
        );
      },
      async put(snapshot: OperationsConfigurationSnapshot) {
        if (!Number.isSafeInteger(snapshot.version) || snapshot.version <= 0) {
          throw new RangeError('Configuration snapshot version must be a positive safe integer.');
        }
        database
          .prepare(
            `INSERT INTO configuration_snapshots(shop_id, version, updated_at, payload_json) VALUES (?, ?, ?, ?)
            ON CONFLICT(shop_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
          )
          .run(snapshot.shopId, snapshot.version, snapshot.updatedAt, serialize(snapshot));
      },
    },
    customerContacts: {
      async getByNormalizedPhone(shopId: ShopId, normalizedPhone: string) {
        return parsePayload<CustomerContact>(
          database
            .prepare(
              'SELECT payload_json FROM customer_contacts WHERE shop_id = ? AND normalized_phone = ?',
            )
            .get(shopId, normalizedPhone),
        );
      },
      async put(contact: CustomerContact) {
        database
          .prepare(
            `INSERT INTO customer_contacts(id, shop_id, normalized_phone, display_phone, name, last_order_at, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(shop_id, normalized_phone) DO UPDATE SET
              id = excluded.id, display_phone = excluded.display_phone, name = excluded.name,
              last_order_at = excluded.last_order_at, payload_json = excluded.payload_json`,
          )
          .run(
            contact.id,
            contact.shopId,
            contact.normalizedPhone,
            contact.displayPhone,
            contact.name,
            contact.lastOrderAt,
            serialize(contact),
          );
      },
    },
    businessDays: {
      async getCanonicalPurchaseProjection(id) {
        const row = database
          .prepare(
            'SELECT purchase_total_minor,purchase_cash_minor FROM canonical_day_verifications WHERE business_day_id=?',
          )
          .get(id);
        return typeof row?.purchase_total_minor === 'number' &&
          typeof row?.purchase_cash_minor === 'number'
          ? {
              totalMinor: moneyMinor(row.purchase_total_minor),
              cashMinor: moneyMinor(row.purchase_cash_minor),
            }
          : null;
      },
      async putCanonicalPurchaseProjection(id, projection) {
        const r = database
          .prepare(
            'UPDATE canonical_day_verifications SET purchase_total_minor=?,purchase_cash_minor=? WHERE business_day_id=?',
          )
          .run(projection.totalMinor, projection.cashMinor, id);
        if (r.changes !== 1)
          throw new Error('Cannot cache purchase payments for an unverified Business Day.');
      },
      async getCanonicalVerification(id) {
        const row = database
          .prepare('SELECT fingerprint FROM canonical_day_verifications WHERE business_day_id=?')
          .get(id);
        return typeof row?.fingerprint === 'string' ? row.fingerprint : null;
      },
      async putCanonicalVerification(id, fingerprint) {
        database
          .prepare(
            'INSERT INTO canonical_day_verifications(business_day_id,fingerprint) VALUES(?,?) ON CONFLICT(business_day_id) DO UPDATE SET fingerprint=excluded.fingerprint',
          )
          .run(id, fingerprint);
      },
      async getById(id: BusinessDayId) {
        return parsePayload<BusinessDay>(
          database.prepare('SELECT payload_json FROM business_days WHERE id = ?').get(id),
        );
      },
      async getOpenForShop(shopId: ShopId) {
        return parsePayload<BusinessDay>(
          database
            .prepare(
              "SELECT payload_json FROM business_days WHERE shop_id = ? AND status = 'OPEN' LIMIT 1",
            )
            .get(shopId),
        );
      },
      async put(day: BusinessDay) {
        database
          .prepare(
            `INSERT INTO business_days(
              id, shop_id, status, started_at, ended_at, started_by_worker_id, ended_by_worker_id,
              last_allocated_display_order_no, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              status = excluded.status, ended_at = excluded.ended_at,
              ended_by_worker_id = excluded.ended_by_worker_id,
              last_allocated_display_order_no = excluded.last_allocated_display_order_no,
              payload_json = excluded.payload_json`,
          )
          .run(
            day.id,
            day.shopId,
            day.status,
            day.startedAt,
            day.endedAt,
            day.startedByWorkerId,
            day.endedByWorkerId,
            day.lastAllocatedDisplayOrderNo,
            serialize(day),
          );
      },
    },
    orders: {
      async getById(id: OrderId) {
        return parsePayload<OrderSnapshot>(
          database.prepare('SELECT payload_json FROM orders WHERE id = ?').get(id),
        );
      },
      async getByIdempotencyKey(shopId: ShopId, idempotencyKey: string) {
        return parsePayload<OrderSnapshot>(
          database
            .prepare('SELECT payload_json FROM orders WHERE shop_id = ? AND idempotency_key = ?')
            .get(shopId, idempotencyKey),
        );
      },
      async listByBusinessDay(businessDayId: BusinessDayId) {
        return database
          .prepare(
            'SELECT payload_json FROM orders WHERE business_day_id = ? ORDER BY created_at ASC, display_order_no ASC',
          )
          .all(businessDayId)
          .map((row) => parsePayload<OrderSnapshot>(row))
          .filter((order): order is OrderSnapshot => order !== null);
      },
      async insert(order: OrderSnapshot) {
        database
          .prepare(
            `INSERT INTO orders(
              id, shop_id, business_day_id, display_order_no, idempotency_key, status, source,
              operator_worker_id, created_at, total_minor, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            order.id,
            order.shopId,
            order.businessDayId,
            order.displayOrderNo,
            order.idempotencyKey,
            order.status,
            order.source,
            order.operatorWorkerId,
            order.createdAt,
            order.totalMinor,
            serialize(order),
          );
      },
      async updateOperationalState(order: OrderSnapshot, options) {
        const existing = parsePayload<OrderSnapshot>(
          database.prepare('SELECT payload_json FROM orders WHERE id = ?').get(order.id),
        );
        if (existing === null) throw new Error(`Order ${order.id} was not found.`);
        if (
          options?.settleOnlinePayment &&
          (!existing.onlinePaymentIntent ||
            existing.onlinePaymentSettlement ||
            existing.payments.length !== 0 ||
            existing.status !== 'ACTIVE' ||
            order.status !== 'DONE' ||
            !order.onlinePaymentSettlement ||
            order.payments.length === 0)
        )
          throw new Error('Invalid first online payment settlement.');
        const updated: OrderSnapshot =
          order.lifecycle === undefined
            ? { ...existing, status: order.status }
            : {
                ...existing,
                status: order.status,
                lifecycle: order.lifecycle,
                ...(options?.settleOnlinePayment
                  ? {
                      payments: order.payments,
                      onlinePaymentSettlement: order.onlinePaymentSettlement!,
                    }
                  : {}),
              };
        database
          .prepare('UPDATE orders SET status = ?, payload_json = ? WHERE id = ?')
          .run(updated.status, serialize(updated), updated.id);
      },
      async getLifecycleSyncCursor(shopId) {
        const row = database
          .prepare('SELECT cursor FROM order_lifecycle_sync_cursors WHERE shop_id = ?')
          .get(shopId) as { cursor?: unknown } | undefined;
        return typeof row?.cursor === 'string' ? row.cursor : null;
      },
      async setLifecycleSyncCursor(shopId, cursor) {
        if (!cursor) throw new Error('Order lifecycle sync cursor must not be empty.');
        database
          .prepare(
            `INSERT INTO order_lifecycle_sync_cursors(shop_id, cursor, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(shop_id) DO UPDATE SET
               cursor = excluded.cursor,
               updated_at = excluded.updated_at`,
          )
          .run(shopId, cursor, new Date().toISOString());
      },
    },
    expenses: {
      async getById(id) {
        const row = parsePayload<Expense>(
          database.prepare('SELECT payload_json FROM expenses WHERE id=?').get(id),
        );
        return row === null ? null : toExpenseLedgerRecord(row);
      },
      async listByBusinessDay(id: BusinessDayId) {
        return database
          .prepare('SELECT payload_json FROM expenses WHERE business_day_id = ?')
          .all(id)
          .map((row) => parsePayload<Expense>(row))
          .filter((expense): expense is Expense => expense !== null)
          .map(toExpenseLedgerRecord);
      },
      async put(expense: Expense) {
        database
          .prepare(
            `INSERT INTO expenses(id, shop_id, business_day_id, kind, amount_minor, paid_from, order_id, created_at, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET amount_minor = excluded.amount_minor, paid_from = excluded.paid_from, payload_json = excluded.payload_json`,
          )
          .run(
            expense.id,
            expense.shopId,
            expense.businessDayId,
            expense.kind,
            expense.amountMinor,
            expense.paidFrom,
            expense.orderId,
            expense.createdAt,
            serialize(expense),
          );
      },
    },
    inventory: {
      async listItemsForShop(shopId: ShopId) {
        return database
          .prepare('SELECT payload_json FROM inventory_items WHERE shop_id = ? ORDER BY id ASC')
          .all(shopId)
          .map((row) => parsePayload<InventoryItem>(row))
          .filter((item): item is InventoryItem => item !== null);
      },
      async replaceConfigurationItems(shopId: ShopId, items: readonly InventoryItem[]) {
        if (items.some((item) => item.shopId !== shopId)) {
          throw new Error('Configuration inventory items must belong to the target shop.');
        }
        const existing = database
          .prepare('SELECT payload_json FROM inventory_items WHERE shop_id = ?')
          .all(shopId)
          .map((row) => parsePayload<InventoryItem>(row))
          .filter((item): item is InventoryItem => item !== null);
        const incomingIds = new Set(items.map((item) => item.id));
        const put = database.prepare(
          `INSERT INTO inventory_items(id, shop_id, name, tracking_mode, active, payload_json) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET name = excluded.name, tracking_mode = excluded.tracking_mode, active = excluded.active, payload_json = excluded.payload_json`,
        );
        const previous = new Map(existing.map((item) => [item.id, item]));
        // A canonical inventory feed definition must not be overwritten by an older catalog snapshot.
        for (const item of items) {
          if (previous.get(item.id)?.lowStockThresholdMicros !== undefined) continue;
          put.run(
            item.id,
            item.shopId,
            item.name,
            item.trackingMode,
            item.active ? 1 : 0,
            serialize(item),
          );
        }
        for (const item of existing) {
          if (incomingIds.has(item.id) || item.lowStockThresholdMicros !== undefined) continue;
          const inactive = { ...item, active: false };
          put.run(
            inactive.id,
            inactive.shopId,
            inactive.name,
            inactive.trackingMode,
            0,
            serialize(inactive),
          );
        }
      },
      async putItem(item: InventoryItem) {
        database
          .prepare(
            `INSERT INTO inventory_items(id, shop_id, name, tracking_mode, active, payload_json) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, tracking_mode = excluded.tracking_mode, active = excluded.active, payload_json = excluded.payload_json`,
          )
          .run(
            item.id,
            item.shopId,
            item.name,
            item.trackingMode,
            item.active ? 1 : 0,
            serialize(item),
          );
      },
      async getBalance(itemId) {
        const row = database
          .prepare(
            `SELECT
              COALESCE(SUM(quantity_delta_micros), 0) AS on_hand_micros,
              COALESCE(SUM(reserved_delta_micros), 0) AS reserved_micros
            FROM inventory_movements
            WHERE item_id = ? AND json_extract(payload_json, '$.localRejectedAt') IS NULL`,
          )
          .get(itemId) as Record<string, unknown> | undefined;
        const onHandMicros = Number(row?.['on_hand_micros'] ?? 0);
        const reservedMicros = Number(row?.['reserved_micros'] ?? 0);
        return {
          onHandMicros,
          reservedMicros,
          availableMicros: onHandMicros - reservedMicros,
        };
      },
      async appendMovement(movement: InventoryMovement) {
        database
          .prepare(
            `INSERT INTO inventory_movements(
              id, shop_id, business_day_id, item_id, movement_type,
              quantity_delta_micros, reserved_delta_micros, idempotency_key,
              worker_id, unit_cost_minor, order_id, created_at, compensates_movement_id, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            movement.id,
            movement.shopId,
            movement.businessDayId,
            movement.itemId,
            movement.movementType,
            movement.quantityDeltaMicros,
            movement.reservedDeltaMicros ?? 0,
            movement.idempotencyKey,
            movement.workerId,
            movement.unitCostMinor ?? null,
            movement.orderId,
            movement.createdAt,
            movement.compensatesMovementId,
            serialize(movement),
          );
      },
      async upsertCanonicalMovement(movement: InventoryMovement) {
        const existing = database
          .prepare('SELECT * FROM inventory_movements WHERE id=?')
          .get(movement.id);
        if (
          existing &&
          typeof existing.shop_id === 'string' &&
          typeof existing.business_day_id === 'string' &&
          database
            .prepare('SELECT 1 FROM operations_writer_state WHERE shop_id=? AND business_day_id=?')
            .get(existing.shop_id, existing.business_day_id)
        ) {
          const old = JSON.parse(String(existing.payload_json)) as InventoryMovement & {
            localRejectedAt?: string;
          };
          // Managed historical movement is immutable. A feed replay of the exact
          // canonical fact is a no-op, not an UPDATE through the day guard.
          if (
            old.localRejectedAt !== undefined ||
            old.id !== movement.id ||
            old.shopId !== movement.shopId ||
            old.businessDayId !== movement.businessDayId ||
            old.itemId !== movement.itemId ||
            old.movementType !== movement.movementType ||
            old.quantityDeltaMicros !== movement.quantityDeltaMicros ||
            (old.reservedDeltaMicros ?? 0) !== (movement.reservedDeltaMicros ?? 0) ||
            old.idempotencyKey !== movement.idempotencyKey ||
            old.workerId !== movement.workerId ||
            old.unitCostMinor !== movement.unitCostMinor ||
            old.orderId !== movement.orderId ||
            old.createdAt !== movement.createdAt ||
            old.compensatesMovementId !== movement.compensatesMovementId
          )
            throw Error(
              'Managed inventory movement conflicts with canonical evidence. Preserve local event.',
            );
          return;
        }
        database
          .prepare(
            `INSERT INTO inventory_movements(
              id, shop_id, business_day_id, item_id, movement_type,
              quantity_delta_micros, reserved_delta_micros, idempotency_key,
              worker_id, unit_cost_minor, order_id, created_at, compensates_movement_id, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              shop_id = excluded.shop_id,
              business_day_id = excluded.business_day_id,
              item_id = excluded.item_id,
              movement_type = excluded.movement_type,
              quantity_delta_micros = excluded.quantity_delta_micros,
              reserved_delta_micros = excluded.reserved_delta_micros,
              idempotency_key = excluded.idempotency_key,
              worker_id = excluded.worker_id,
              unit_cost_minor = excluded.unit_cost_minor,
              order_id = excluded.order_id,
              created_at = excluded.created_at,
              compensates_movement_id = excluded.compensates_movement_id,
              payload_json = excluded.payload_json`,
          )
          .run(
            movement.id,
            movement.shopId,
            movement.businessDayId,
            movement.itemId,
            movement.movementType,
            movement.quantityDeltaMicros,
            movement.reservedDeltaMicros ?? 0,
            movement.idempotencyKey,
            movement.workerId,
            movement.unitCostMinor ?? null,
            movement.orderId,
            movement.createdAt,
            movement.compensatesMovementId,
            serialize(movement),
          );
      },
      async rejectLocalBulkMovement(movement, rejectedAt) {
        const original = parsePayload<InventoryMovement>(
          database
            .prepare('SELECT payload_json FROM inventory_movements WHERE id = ?')
            .get(movement.id),
        );
        if (
          original === null ||
          original.shopId !== movement.shopId ||
          original.itemId !== movement.itemId ||
          original.movementType !== movement.movementType ||
          original.idempotencyKey !== movement.idempotencyKey ||
          original.quantityDeltaMicros !== movement.quantityDeltaMicros
        )
          throw new Error('Rejected Bulk Stock movement identity is missing or changed.');
        const dependents = database
          .prepare('SELECT payload_json FROM inventory_movements WHERE compensates_movement_id = ?')
          .all(movement.id)
          .map((row) => parsePayload<InventoryMovement>(row)!);
        const update = database.prepare(
          'UPDATE inventory_movements SET payload_json = ? WHERE id = ?',
        );
        update.run(serialize({ ...original, localRejectedAt: rejectedAt }), original.id);
        for (const dependent of dependents) {
          if (dependent.movementType !== 'UNDO_BULK_UNIT_FINISHED')
            throw new Error('Unexpected dependent Bulk Stock movement.');
          update.run(serialize({ ...dependent, localRejectedAt: rejectedAt }), dependent.id);
        }
        return dependents;
      },
      async getWeightedUnitCost(itemId) {
        const canonical = database
          .prepare(
            'SELECT weighted_unit_cost_minor FROM inventory_cost_revisions WHERE item_id = ?',
          )
          .get(itemId);
        if (canonical !== undefined)
          return canonical['weighted_unit_cost_minor'] == null
            ? undefined
            : Number(canonical['weighted_unit_cost_minor']);
        const row = database
          .prepare('SELECT weighted_unit_cost_minor FROM inventory_cost_state WHERE item_id = ?')
          .get(itemId) as { weighted_unit_cost_minor?: unknown } | undefined;
        return row?.weighted_unit_cost_minor == null
          ? undefined
          : Number(row.weighted_unit_cost_minor);
      },
      async putWeightedUnitCost(shopId, itemId, unitCostMinor) {
        if (!Number.isFinite(unitCostMinor) || unitCostMinor < 0) {
          throw new Error('Inventory weighted cost must be a non-negative finite number.');
        }
        const result = database
          .prepare(
            `INSERT INTO inventory_cost_state(item_id, shop_id, weighted_unit_cost_minor, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(item_id) DO UPDATE SET
               shop_id = excluded.shop_id,
               weighted_unit_cost_minor = excluded.weighted_unit_cost_minor,
               updated_at = excluded.updated_at
             WHERE inventory_cost_state.shop_id = excluded.shop_id`,
          )
          .run(itemId, shopId, unitCostMinor, new Date().toISOString());
        if (result.changes !== 1) throw new Error('Inventory cost item scope mismatch.');
      },
      async clearWeightedUnitCost(shopId, itemId) {
        database
          .prepare('DELETE FROM inventory_cost_state WHERE shop_id = ? AND item_id = ?')
          .run(shopId, itemId);
      },
      async getWeightedUnitCostRevision(shopId, itemId) {
        const row = database
          .prepare(
            'SELECT version, weighted_unit_cost_minor FROM inventory_cost_revisions WHERE shop_id = ? AND item_id = ?',
          )
          .get(shopId, itemId);
        return row === undefined
          ? null
          : {
              version: Number(row['version']),
              weightedUnitCostMinor:
                row['weighted_unit_cost_minor'] == null
                  ? null
                  : Number(row['weighted_unit_cost_minor']),
            };
      },
      async putWeightedUnitCostRevision(shopId, itemId, version, weightedUnitCostMinor) {
        const result = database
          .prepare(
            `INSERT INTO inventory_cost_revisions(item_id, shop_id, version, weighted_unit_cost_minor) VALUES (?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET version = excluded.version, weighted_unit_cost_minor = excluded.weighted_unit_cost_minor
          WHERE inventory_cost_revisions.shop_id = excluded.shop_id AND inventory_cost_revisions.version <= excluded.version`,
          )
          .run(itemId, shopId, version, weightedUnitCostMinor);
        if (result.changes !== 1)
          throw new Error('Inventory cost revision scope or version mismatch.');
      },
      async getInventorySyncCursor(shopId) {
        const row = database
          .prepare('SELECT cursor FROM inventory_sync_cursors WHERE shop_id = ?')
          .get(shopId) as { cursor?: unknown } | undefined;
        return typeof row?.cursor === 'string' ? row.cursor : null;
      },
      async getInventorySyncVerifiedAt(shopId) {
        const row = database
          .prepare('SELECT updated_at FROM inventory_sync_cursors WHERE shop_id = ?')
          .get(shopId) as { updated_at?: unknown } | undefined;
        return typeof row?.updated_at === 'string' && Number.isFinite(Date.parse(row.updated_at))
          ? row.updated_at
          : null;
      },
      async setInventorySyncCursor(shopId, cursor, verifiedAt = null) {
        if (!cursor) throw new Error('Inventory sync cursor must not be empty.');
        database
          .prepare(
            `INSERT INTO inventory_sync_cursors(shop_id, cursor, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(shop_id) DO UPDATE SET
               cursor = excluded.cursor,
               updated_at = excluded.updated_at`,
          )
          .run(shopId, cursor, verifiedAt ?? '');
      },
      async listMovementsForOrder(orderId: OrderId) {
        return database
          .prepare(
            'SELECT payload_json FROM inventory_movements WHERE order_id = ? ORDER BY created_at ASC, id ASC',
          )
          .all(orderId)
          .map((row) => parsePayload<InventoryMovement>(row))
          .filter((movement): movement is InventoryMovement => movement !== null);
      },
    },
    reconciliations: {
      async put(reconciliation: Reconciliation) {
        database
          .prepare(
            `INSERT INTO reconciliations(id, shop_id, business_day_id, created_by_worker_id, created_at, payload_json)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(shop_id, business_day_id) DO UPDATE SET
              id = excluded.id, created_by_worker_id = excluded.created_by_worker_id,
              created_at = excluded.created_at, payload_json = excluded.payload_json`,
          )
          .run(
            reconciliation.id,
            reconciliation.shopId,
            reconciliation.businessDayId,
            reconciliation.createdByWorkerId,
            reconciliation.createdAt,
            serialize(reconciliation),
          );
      },
    },
    audit: {
      async append(event: AuditEvent) {
        database
          .prepare(
            `INSERT INTO audit_events(
              id, shop_id, business_day_id, aggregate_type, aggregate_id, event_type, worker_id, created_at, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            event.id,
            event.shopId,
            event.businessDayId,
            event.aggregateType,
            event.aggregateId,
            event.eventType,
            event.workerId,
            event.createdAt,
            serialize(event),
          );
      },
    },
    outbox: {
      async append(event: OutboxEvent) {
        appendSqliteOutbox(database, event);
      },
      async getPendingByIdempotencyKey(shopId, key) {
        assertLegacyOutboxReadable(database, shopId);
        return parseOutboxPayload(
          database
            .prepare(
              'SELECT payload_json, aggregate_revision FROM outbox_events WHERE shop_id = ? AND idempotency_key = ? AND delivered_at IS NULL AND quarantined_at IS NULL',
            )
            .get(shopId, key),
        );
      },
      async listPending(now: Instant, limit: number, shopId?: ShopId) {
        assertLegacyOutboxReadable(database, shopId);
        if (!Number.isSafeInteger(limit) || limit <= 0) {
          throw new RangeError('Outbox pending limit must be a positive safe integer.');
        }
        // Retry delay is capped. A deadline beyond that horizon indicates a
        // backward wall-clock correction, not an instruction to stop for days.
        // Never skip an earlier genuinely delayed event or change its envelope.
        const retryHorizon = new Date(Date.parse(now) + OUTBOX_MAX_RETRY_DELAY_MS).toISOString();
        // SQLite rowid records durable append order. Wall-clock timestamps can move backwards.
        const rows =
          shopId === undefined
            ? database
                .prepare(
                  `SELECT candidate.payload_json, candidate.aggregate_revision
                   FROM outbox_events AS candidate
                   WHERE candidate.delivered_at IS NULL
                     AND candidate.quarantined_at IS NULL
                     AND (candidate.next_attempt_at IS NULL OR candidate.next_attempt_at <= ? OR candidate.next_attempt_at > ?)
                     AND NOT EXISTS (
                       SELECT 1 FROM outbox_events AS earlier
                       WHERE earlier.shop_id = candidate.shop_id
                         AND earlier.delivered_at IS NULL
                         AND earlier.quarantined_at IS NULL
                         AND earlier.next_attempt_at > ? AND earlier.next_attempt_at <= ?
                         AND (COALESCE(earlier.recovery_before_rowid,earlier.rowid), CASE WHEN earlier.recovery_before_rowid IS NULL THEN 2 WHEN earlier.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,earlier.rowid) < (COALESCE(candidate.recovery_before_rowid,candidate.rowid), CASE WHEN candidate.recovery_before_rowid IS NULL THEN 2 WHEN candidate.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,candidate.rowid)
                     )
                   ORDER BY COALESCE(candidate.recovery_before_rowid,candidate.rowid), CASE WHEN candidate.recovery_before_rowid IS NULL THEN 2 WHEN candidate.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,candidate.rowid LIMIT ?`,
                )
                .all(now, retryHorizon, now, retryHorizon, limit)
            : database
                .prepare(
                  `SELECT candidate.payload_json, candidate.aggregate_revision
                   FROM outbox_events AS candidate
                   WHERE candidate.delivered_at IS NULL
                     AND candidate.quarantined_at IS NULL
                     AND (candidate.next_attempt_at IS NULL OR candidate.next_attempt_at <= ? OR candidate.next_attempt_at > ?)
                     AND candidate.shop_id = ?
                     AND NOT EXISTS (
                       SELECT 1 FROM outbox_events AS earlier
                       WHERE earlier.shop_id = candidate.shop_id
                         AND earlier.delivered_at IS NULL
                         AND earlier.quarantined_at IS NULL
                         AND earlier.next_attempt_at > ? AND earlier.next_attempt_at <= ?
                         AND (COALESCE(earlier.recovery_before_rowid,earlier.rowid), CASE WHEN earlier.recovery_before_rowid IS NULL THEN 2 WHEN earlier.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,earlier.rowid) < (COALESCE(candidate.recovery_before_rowid,candidate.rowid), CASE WHEN candidate.recovery_before_rowid IS NULL THEN 2 WHEN candidate.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,candidate.rowid)
                     )
                   ORDER BY COALESCE(candidate.recovery_before_rowid,candidate.rowid), CASE WHEN candidate.recovery_before_rowid IS NULL THEN 2 WHEN candidate.event_type='BUSINESS_DAY_STARTED' THEN 0 ELSE 1 END,candidate.rowid LIMIT ?`,
                )
                .all(now, retryHorizon, shopId, now, retryHorizon, limit);
        return rows
          .map((row) => parseOutboxPayload(row))
          .filter((event): event is OutboxEvent => event !== null);
      },
      async listOfflineConflictReviews(shopId?: ShopId) {
        const scope = shopId === undefined ? '' : ' AND shop_id = ?';
        const params = shopId === undefined ? [] : [shopId];
        const origins = database
          .prepare(
            `SELECT id, shop_id, aggregate_id, aggregate_revision FROM outbox_events WHERE delivered_at IS NULL
           AND quarantined_at IS NOT NULL AND owner_review_resolved_at IS NULL AND blocked_by_event_id IS NULL
           AND last_error LIKE 'OWNER_REVIEW:%'${scope} ORDER BY created_at,id LIMIT 10`,
          )
          .all(...params) as {
          id: OutboxEventId;
          shop_id: ShopId;
          aggregate_id: string;
          aggregate_revision: number;
        }[];
        return origins.map((origin) => ({
          conflictId: origin.id,
          events: database
            .prepare(
              `SELECT payload_json, aggregate_revision FROM outbox_events WHERE shop_id=?
             AND aggregate_type='ORDER' AND aggregate_id=? AND aggregate_revision>=? AND owner_review_resolved_at IS NULL ORDER BY aggregate_revision,rowid`,
            )
            .all(origin.shop_id, origin.aggregate_id, origin.aggregate_revision)
            .map((row) => parseOutboxPayload(row))
            .filter((event): event is OutboxEvent => event !== null),
        }));
      },
      async hasUnresolvedOwnerReview(shopId: ShopId, orderId: OrderId) {
        return (
          database
            .prepare(
              `SELECT 1 FROM outbox_events WHERE shop_id=? AND aggregate_type='ORDER' AND aggregate_id=? AND delivered_at IS NULL
          AND quarantined_at IS NOT NULL AND owner_review_resolved_at IS NULL AND last_error LIKE 'OWNER_REVIEW:%' LIMIT 1`,
            )
            .get(shopId, orderId) !== undefined
        );
      },
      async markOwnerReviewResolved(id: OutboxEventId, resolvedAt: Instant) {
        const result = database
          .prepare(
            'UPDATE outbox_events SET owner_review_resolved_at=? WHERE id=? AND delivered_at IS NULL AND quarantined_at IS NOT NULL',
          )
          .run(resolvedAt, id);
        if (result.changes !== 1)
          throw new Error('Owner review can resolve only an exact quarantined local event.');
      },
      async getDeliveryStatus(shopId?: ShopId) {
        const whereShop = shopId === undefined ? '' : ' AND shop_id = ?';
        const parameters = shopId === undefined ? [] : [shopId];
        const summary = database
          .prepare(
            `SELECT
               (SELECT COUNT(*) FROM outbox_events WHERE delivered_at IS NULL
                 AND quarantined_at IS NULL${whereShop}) AS pending_count,
               (SELECT COUNT(*) FROM outbox_events WHERE delivered_at IS NULL
                 AND quarantined_at IS NOT NULL AND owner_review_resolved_at IS NULL${whereShop}) AS quarantined_count,
               (SELECT MIN(next_attempt_at) FROM outbox_events WHERE delivered_at IS NULL
                 AND quarantined_at IS NULL${whereShop}) AS next_attempt_at,
               (SELECT MAX(delivered_at) FROM outbox_events WHERE delivered_at IS NOT NULL
                 ${whereShop}) AS last_successful_delivery_at`,
          )
          .get(...parameters, ...parameters, ...parameters, ...parameters) as
          | {
              pending_count: number;
              quarantined_count: number;
              next_attempt_at: string | null;
              last_successful_delivery_at: string | null;
            }
          | undefined;
        const latestFailure = database
          .prepare(
            `SELECT id, event_type, business_day_id, quarantined_at, last_error
             FROM outbox_events
             WHERE delivered_at IS NULL AND owner_review_resolved_at IS NULL
               AND last_error IS NOT NULL${whereShop}
             ORDER BY CASE WHEN last_error LIKE 'Canonical Business Day % remains OPEN.%' OR last_error LIKE 'End Day financial snapshot changed%' OR last_error LIKE 'End Day purchase totals changed%' OR last_error LIKE 'Local outbox recovery evidence conflict.%' THEN 0 ELSE 1 END, created_at DESC
             LIMIT 1`,
          )
          .get(...parameters) as
          | {
              id: string;
              event_type: string;
              business_day_id: string | null;
              quarantined_at: string | null;
              last_error: string;
            }
          | undefined;
        return {
          pendingCount: summary?.pending_count ?? 0,
          quarantinedCount: summary?.quarantined_count ?? 0,
          nextAttemptAt: (summary?.next_attempt_at ?? null) as Instant | null,
          lastError:
            latestFailure === undefined
              ? null
              : latestFailure.quarantined_at === null
                ? latestFailure.last_error
                : `${latestFailure.last_error} Event: ${latestFailure.event_type} ${latestFailure.id}; Business Day: ${latestFailure.business_day_id ?? 'none'}.`,
          lastSuccessfulDeliveryAt: (summary?.last_successful_delivery_at ??
            null) as Instant | null,
        };
      },
      async markDelivered(id: OutboxEventId, deliveredAt: Instant) {
        const existing = parseOutboxPayload(
          database
            .prepare('SELECT payload_json, aggregate_revision FROM outbox_events WHERE id = ?')
            .get(id),
        );
        if (existing === null) throw new Error(`Outbox event ${id} was not found.`);
        const updated: OutboxEvent = {
          ...existing,
          deliveredAt,
          lastError: null,
          nextAttemptAt: null,
        };
        database
          .prepare(
            'UPDATE outbox_events SET delivered_at = ?, last_error = NULL, next_attempt_at = NULL, payload_json = ? WHERE id = ?',
          )
          .run(deliveredAt, serialize(updated), id);
      },
      async recordFailure(
        id: OutboxEventId,
        attemptCount: number,
        nextAttemptAt: Instant,
        lastError: string,
      ) {
        const existing = parseOutboxPayload(
          database
            .prepare('SELECT payload_json, aggregate_revision FROM outbox_events WHERE id = ?')
            .get(id),
        );
        if (existing === null) throw new Error(`Outbox event ${id} was not found.`);
        const updated: OutboxEvent = { ...existing, attemptCount, nextAttemptAt, lastError };
        database
          .prepare(
            'UPDATE outbox_events SET attempt_count = ?, next_attempt_at = ?, last_error = ?, payload_json = ? WHERE id = ?',
          )
          .run(attemptCount, nextAttemptAt, lastError, serialize(updated), id);
        if (
          existing.businessDayId !== null &&
          ((lastError.startsWith('Canonical Business Day ') &&
            lastError.includes(' remains OPEN.')) ||
            lastError.startsWith('End Day financial snapshot changed') ||
            lastError.startsWith('End Day purchase totals changed'))
        ) {
          database
            .prepare(
              "INSERT INTO canonical_day_verifications(business_day_id,fingerprint) SELECT id,'CONFLICT' FROM business_days WHERE id=? ON CONFLICT(business_day_id) DO UPDATE SET fingerprint=CASE WHEN canonical_day_verifications.fingerprint LIKE 'RECOVERY_ONLY%' THEN 'RECOVERY_ONLY_CONFLICT' ELSE 'CONFLICT' END",
            )
            .run(existing.businessDayId);
        }
      },
      async quarantine(id: OutboxEventId, quarantinedAt: Instant, reason: string) {
        const existing = parseOutboxPayload(
          database
            .prepare('SELECT payload_json, aggregate_revision FROM outbox_events WHERE id = ?')
            .get(id),
        );
        if (existing === null) throw new Error(`Outbox event ${id} was not found.`);
        const updated: OutboxEvent = { ...existing, lastError: reason, nextAttemptAt: null };
        database
          .prepare(
            `UPDATE outbox_events
             SET quarantined_at = ?, permanent_failure_reason = ?, last_error = ?, next_attempt_at = NULL, payload_json = ?
             WHERE id = ?`,
          )
          .run(quarantinedAt, reason, reason, serialize(updated), id);
      },
      async quarantineDependents(origin: OutboxEvent, quarantinedAt: Instant, reason: string) {
        if (origin.aggregateRevision === null) return 0;
        const rows = database
          .prepare(
            `SELECT id, payload_json, aggregate_revision, quarantined_at, next_attempt_at
             FROM outbox_events
             WHERE shop_id = ? AND aggregate_type = ? AND aggregate_id = ?
               AND delivered_at IS NULL AND quarantined_at IS NULL
               AND aggregate_revision IS NOT NULL AND aggregate_revision > ?
             ORDER BY aggregate_revision ASC, created_at ASC`,
          )
          .all(origin.shopId, origin.aggregateType, origin.aggregateId, origin.aggregateRevision);
        let blocked = 0;
        for (const row of rows) {
          const dependent = parseOutboxPayload(row);
          if (dependent === null) continue;
          const blockedReason = `DEPENDENCY_BLOCKED_BY:${origin.id}:${reason}`;
          const updated: OutboxEvent = {
            ...dependent,
            lastError: blockedReason,
            nextAttemptAt: null,
          };
          database
            .prepare(
              `UPDATE outbox_events
               SET quarantined_at = ?, permanent_failure_reason = ?, blocked_by_event_id = ?,
                   last_error = ?, next_attempt_at = NULL, payload_json = ?
               WHERE id = ?`,
            )
            .run(
              quarantinedAt,
              blockedReason,
              origin.id,
              blockedReason,
              serialize(updated),
              dependent.id,
            );
          blocked += 1;
        }
        return blocked;
      },
      async recoverMissingBusinessDayStart(businessDayId: BusinessDayId) {
        const row = database
          .prepare(
            `SELECT rowid, recovery_before_rowid, id, payload_json, aggregate_revision, delivered_at,
                    quarantined_at, next_attempt_at
             FROM outbox_events
             WHERE business_day_id = ? AND event_type = 'BUSINESS_DAY_STARTED'
             ORDER BY rowid ASC LIMIT 1`,
          )
          .get(businessDayId);
        const event = parseOutboxPayload(row);
        if (event === null) return 'MISSING';
        const metadata = row as {
          readonly rowid: number;
          readonly recovery_before_rowid: number | null;
          readonly quarantined_at?: string | null;
          readonly next_attempt_at?: string | null;
          readonly delivered_at?: string | null;
        };
        const earliestDependent = database
          .prepare(
            `SELECT MIN(COALESCE(recovery_before_rowid,rowid)) AS position
             FROM outbox_events
             WHERE shop_id = ? AND id <> ? AND delivered_at IS NULL
               AND quarantined_at IS NULL AND business_day_id = ?`,
          )
          .get(event.shopId, event.id, businessDayId) as { readonly position: number | null };
        const position = earliestDependent.position;
        const recoveryBeforeRowid =
          position !== null && position < metadata.rowid ? position : null;
        if (
          metadata.delivered_at == null &&
          metadata.quarantined_at == null &&
          metadata.next_attempt_at == null &&
          metadata.recovery_before_rowid === recoveryBeforeRowid
        ) {
          return 'PRESENT';
        }
        const recovered: OutboxEvent = {
          ...event,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        };
        database
          .prepare(
            `UPDATE outbox_events
             SET attempt_count = 0, next_attempt_at = NULL, last_error = NULL,
                 delivered_at = NULL,
                 quarantined_at = NULL, permanent_failure_reason = NULL,
                 blocked_by_event_id = NULL, recovery_before_rowid = ?, payload_json = ?
             WHERE id = ?`,
          )
          .run(recoveryBeforeRowid, serialize(recovered), event.id);
        return 'RECOVERED';
      },
      async recoverMissingOrderPlacement(orderId: OrderId) {
        const row = database
          .prepare(
            `SELECT rowid, recovery_before_rowid, id, payload_json, delivered_at, quarantined_at, next_attempt_at
             FROM outbox_events
             WHERE aggregate_type = 'ORDER' AND aggregate_id = ? AND event_type = 'ORDER_PLACED'
             ORDER BY rowid ASC LIMIT 1`,
          )
          .get(orderId);
        const event = parseOutboxPayload(row);
        if (event === null) return 'MISSING';
        const metadata = row as {
          readonly rowid: number;
          readonly recovery_before_rowid: number | null;
          readonly quarantined_at?: string | null;
          readonly next_attempt_at?: string | null;
          readonly delivered_at?: string | null;
        };
        const earliestDependent = database
          .prepare(
            `SELECT MIN(COALESCE(recovery_before_rowid,rowid)) AS position
             FROM outbox_events
             WHERE shop_id = ? AND id <> ? AND delivered_at IS NULL
               AND quarantined_at IS NULL AND aggregate_type = 'ORDER' AND aggregate_id = ?`,
          )
          .get(event.shopId, event.id, orderId) as { readonly position: number | null };
        const position = earliestDependent.position;
        const recoveryBeforeRowid =
          position !== null && position < metadata.rowid ? position : null;
        if (
          metadata.delivered_at == null &&
          metadata.quarantined_at == null &&
          metadata.next_attempt_at == null &&
          metadata.recovery_before_rowid === recoveryBeforeRowid
        ) {
          return 'PRESENT';
        }
        const recovered: OutboxEvent = {
          ...event,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        };
        database
          .prepare(
            `UPDATE outbox_events
             SET attempt_count = 0, next_attempt_at = NULL, last_error = NULL,
                 delivered_at = NULL, quarantined_at = NULL,
                 permanent_failure_reason = NULL, blocked_by_event_id = NULL,
                 recovery_before_rowid = ?, payload_json = ? WHERE id = ?`,
          )
          .run(recoveryBeforeRowid, serialize(recovered), event.id);
        return 'RECOVERED';
      },
    },
  };
}

export class SqliteOperationsDatabase implements OperationsDatabase {
  readonly #database: DatabaseSync;
  #initialized = false;
  #closing: Promise<void> | null = null;

  constructor(path: string) {
    assertNoOrphanedRecoveryFiles(path);
    this.#database = new DatabaseSync(path, { timeout: 5_000 });
  }

  async initialize(): Promise<void> {
    if (this.#initialized) return;
    this.#database.exec('PRAGMA foreign_keys = ON;');
    this.#database.exec('PRAGMA synchronous = FULL;');
    this.#database.exec('PRAGMA busy_timeout = 5000;');
    applySqliteMigrations(this.#database);
    this.#initialized = true;
  }

  async transaction<Result>(
    work: (transaction: OperationsTransaction) => Promise<Result>,
  ): Promise<Result> {
    if (!this.#initialized || this.#closing) {
      throw new Error('SQLite Operations database must be initialized before use.');
    }
    return withSqliteFileWrite(this.#database, async () => {
      this.#database.exec('BEGIN IMMEDIATE');
      try {
        const result = await work(createTransaction(this.#database));
        this.#database.exec('COMMIT');
        return result;
      } catch (error) {
        if (this.#database.isTransaction) this.#database.exec('ROLLBACK');
        throw error;
      }
    });
  }

  /** Internal v2 protocol primitives. No production IPC, worker, or sync route uses these until all phases are integrated. */
  async readPreparedRecoveryIntent(scope:VerifiedWriterEpoch){return this.transaction(async()=>readPreparedRecoveryIntent(this.#database,scope));}
  async preparePreparedRecoveryIntent(scope:VerifiedWriterEpoch,opening:LocalOpeningIntent,actor:WorkerId,ids:{commandId:string;sealId:string;localFenceId:string},preview:unknown,counts:readonly PreparedRecoveryCount[]){return this.transaction(async()=>preparePreparedRecoveryIntent(this.#database,scope,opening,actor,ids,preview,counts));}
  async acknowledgePreparedRecoveryIntent(scope:VerifiedWriterEpoch,outcome:CanonicalManagedClose){return this.transaction(tx=>acknowledgePreparedRecoveryIntent(this.#database,tx,scope,outcome));}
  async prepareLocalPrimaryActivationIntent(scope:VerifiedWriterEpoch,intent:LocalActivationIntent){return this.transaction(tx=>prepareLocalPrimaryActivationIntent(this.#database,tx,scope,intent));}
  async readPendingPrimaryActivation(scope:VerifiedWriterEpoch){return this.transaction(async()=>readPendingPrimaryActivation(this.#database,scope));}
  async markPrimaryActivationStale(scope:VerifiedWriterEpoch,response:{state:'SYNC_REQUIRED';businessDayId:string;attemptId:string}){return this.transaction(async()=>markPrimaryActivationStale(this.#database,scope,response));}
  async readCanonicalPrimaryActivation(scope:VerifiedWriterEpoch){return this.transaction(async()=>readCanonicalPrimaryActivation(this.#database,scope));}
  async persistPreparedActivationProof(scope:VerifiedWriterEpoch,proof:PreparedActivationProof){return this.transaction(tx=>persistPreparedActivationProof(this.#database,tx,scope,proof));}
  async importCanonicalPrimaryActivation(scope:VerifiedWriterEpoch,outcome:CanonicalPrimaryActivation){return this.transaction(tx=>importCanonicalPrimaryActivation(this.#database,tx,scope,outcome));}
  async prepareManagedOnlineRejection(
    intent: ManagedOnlineRejectionIntent,
    canonicalClaim: unknown,
    now: string,
  ) {
    return this.transaction(async () =>
      prepareManagedOnlineRejection(this.#database, intent, canonicalClaim, now),
    );
  }
  async resolveManagedOnlineRejection(
    intent: ManagedOnlineRejectionIntent,
    authenticatedProof: unknown,
  ) {
    return this.transaction(async () =>
      resolveManagedOnlineRejection(this.#database, intent, authenticatedProof),
    );
  }
  async readPendingManagedOnlineRejections(scope: VerifiedWriterEpoch) {
    return this.transaction(async () => readPendingManagedOnlineRejections(this.#database, scope));
  }
  async fencePreparedEmptyDay(
    scope: VerifiedWriterEpoch,
    intent: LocalOpeningIntent,
    sealId: string,
    localFenceId: string,
    preview: PreparedEmptyServerPreview,
  ) {
    return this.transaction(async () =>
      fencePreparedEmptyDay(this.#database, scope, intent, sealId, localFenceId, preview),
    );
  }
  async readPendingCanonicalCloseScope(): Promise<VerifiedWriterEpoch | null> {
    return this.transaction(async () => {
      const rows = this.#database
        .prepare(
          "SELECT w.* FROM operations_writer_state w JOIN business_days d ON d.id=w.business_day_id AND d.shop_id=w.shop_id JOIN operations_writer_remote_close_proofs p ON p.shop_id=w.shop_id AND p.business_day_id=w.business_day_id AND p.epoch=w.epoch WHERE d.status='OPEN' AND w.state='FENCED' LIMIT 2",
        )
        .all();
      if (rows.length > 1)
        throw Error('Multiple pending canonical close scopes. Preserve local evidence.');
      const r = rows[0];
      return r
        ? {
            shopId: parseEntityId<ShopId>(String(r.shop_id)),
            businessDayId: parseEntityId<BusinessDayId>(String(r.business_day_id)),
            writerDeviceId: parseEntityId<DeviceId>(String(r.writer_device_id)),
            writerEpoch: Number(r.epoch),
            activationId: String(r.activation_id),
          }
        : null;
    });
  }
  async importCanonicalManagedClose(scope: VerifiedWriterEpoch, outcome: CanonicalManagedClose) {
    return this.transaction((tx) =>
      importCanonicalManagedClose(this.#database, tx, scope, outcome),
    );
  }
  async persistPrimaryClockAnchor(intent: LocalOpeningIntent, anchor: DurablePrimaryClockAnchor) {
    return this.transaction(async () => persistPrimaryClockAnchor(this.#database, intent, anchor));
  }
  async readPrimaryClockAnchor(intent: LocalOpeningIntent, bootIdentity: string) {
    return this.transaction(async () =>
      readPrimaryClockAnchor(this.#database, intent, bootIdentity),
    );
  }
  async prepareInitialAttendanceRequest(
    intent: LocalOpeningIntent,
    proof: LocalStockBaselineProof,
  ) {
    return this.transaction((tx) =>
      prepareInitialAttendanceRequest(this.#database, tx, intent, proof),
    );
  }
  async markInitialAttendanceRequestStale(
    intent: LocalOpeningIntent,
    request: InitialAttendanceRequest,
  ) {
    return this.transaction(async () =>
      markInitialAttendanceRequestStale(this.#database, intent, request),
    );
  }
  async hydratePreparedInitialAttendance(
    intent: LocalOpeningIntent,
    server: PreparedInitialAttendance,
  ) {
    return this.transaction((tx) =>
      hydratePreparedInitialAttendance(this.#database, tx, intent, server),
    );
  }
  async readPreparedLocalStockBaseline(intent: LocalOpeningIntent) {
    return this.transaction(async () => readPreparedLocalStockBaseline(this.#database, intent));
  }
  async readManagedOpeningCheckpoint(shopId:ShopId,deviceId:DeviceId){return this.transaction(async()=>readManagedOpeningCheckpoint(this.#database,shopId,deviceId));}
  async prepareLocalPrimaryOpen(request: LocalOpeningIntent) {
    return this.transaction(async () => prepareLocalPrimaryOpen(this.#database, request));
  }
  async hydratePreparedPrimaryOpen(server: ServerPreparedOpening) {
    return this.transaction((tx) => hydratePreparedPrimaryOpen(this.#database, tx, server));
  }
  async verifyPersistedPrimaryWriter(
    scope: VerifiedWriterEpoch,
  ): Promise<ReturnType<typeof readVerifiedWriterState>> {
    return this.transaction(async () => readVerifiedWriterState(this.#database, scope));
  }
  async persistVerifiedWriterEpoch(scope: VerifiedWriterEpoch): Promise<void> {
    return this.transaction(async () => persistWriterEpoch(this.#database, scope));
  }

  async executePrimaryCommand(
    command: VerifiedPrimaryCommand,
    work: (transaction: OperationsTransaction) => Promise<JsonValue>,
  ): Promise<PrimaryCommandOutcome> {
    return this.transaction(async (transaction) => {
      const replay = beginPrimaryCommand(this.#database, command);
      if (replay) return replay;
      const outcome = await work(transaction);
      return finishPrimaryCommand(this.#database, command, outcome);
    });
  }

  async recordPrimaryPosRejection(
    c: VerifiedPrimaryCommand,
    rejectionId: string,
    reason: PrimaryPosRejectionReason,
  ): Promise<PrimaryNegativeReceipt> {
    return this.transaction(async () =>
      recordPrimaryPosRejection(this.#database, c, rejectionId, reason),
    );
  }
  async readPendingPrimaryRejection(
    scope: VerifiedWriterEpoch,
  ): Promise<PrimaryNegativeReceipt | null> {
    return this.transaction(async () => readPendingPrimaryRejection(this.#database, scope));
  }
  async acknowledgePrimaryRejection(
    scope: VerifiedWriterEpoch,
    proof: PrimaryNegativeReceipt,
  ): Promise<void> {
    return this.transaction(async () => acknowledgePrimaryRejection(this.#database, scope, proof));
  }
  async preparePrimaryClose(scope: VerifiedWriterEpoch, sealId: string): Promise<void> {
    return this.transaction(async () => prepareWriterClose(this.#database, scope, sealId));
  }

  async fencePrimaryWriter(
    scope: VerifiedWriterEpoch,
    sealId: string,
    localFenceId: string,
  ): Promise<LocalJournalFence> {
    return this.transaction(async () => fenceWriter(this.#database, scope, sealId, localFenceId));
  }

  async fencePrimaryWriterForRemoteClose(
    scope: VerifiedWriterEpoch,
    sealId: string,
    localFenceId: string,
  ): Promise<StrictRemoteCloseProof> {
    return this.transaction(async () =>
      fenceWriterForRemoteClose(this.#database, scope, sealId, localFenceId),
    );
  }

  async readFencedJournalProof(
    scope: VerifiedWriterEpoch,
    sealId: string,
    localFenceId: string,
  ): Promise<LocalJournalFence> {
    return this.transaction(async () =>
      readJournalProof(this.#database, scope, sealId, localFenceId),
    );
  }

  async readPendingSecondaryReady(
    scope: VerifiedWriterEpoch,
  ): Promise<ReturnType<typeof readPendingSecondaryReady>> {
    return this.transaction(async () => readPendingSecondaryReady(this.#database, scope));
  }

  async readPendingSecondarySettlement(
    scope: VerifiedWriterEpoch,
  ): Promise<ReturnType<typeof readPendingSecondarySettlement>> {
    return this.transaction(async () => readPendingSecondarySettlement(this.#database, scope));
  }

  async readPendingSecondaryManagedWork(
    scope: VerifiedWriterEpoch,
  ): Promise<ReturnType<typeof readPendingSecondaryManagedWork>> {
    return this.transaction(async () => readPendingSecondaryManagedWork(this.#database, scope));
  }
  async readPendingLocalTypedWork<K extends VerifiedPrimaryCommand['kind']>(
    scope: VerifiedWriterEpoch,
    acceptedKinds: readonly K[],
  ) {
    return this.transaction(async () =>
      readPendingLocalTypedWork(this.#database, scope, acceptedKinds),
    );
  }
  async readPendingLocalPosWork(scope: VerifiedWriterEpoch) {
    return this.transaction(async () => readPendingLocalPosWork(this.#database, scope));
  }
  async readPrimaryJournalEnvelope(eventId: string): Promise<PrimaryJournalEnvelope | null> {
    return this.transaction(async () => readPrimaryEnvelope(this.#database, eventId));
  }

  async close(): Promise<void> {
    if (this.#closing !== null) return this.#closing;
    this.#closing = withSqliteFileWrite(this.#database, () => {
      this.#database.close();
      this.#initialized = false;
    });
    try {
      await this.#closing;
    } catch (error) {
      this.#closing = null;
      throw error;
    }
  }
}
