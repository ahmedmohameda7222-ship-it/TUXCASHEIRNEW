export const INDEXED_DB_VERSION = 18;

export const INDEXED_DB_STORES = [
  'shops',
  'devices',
  'workers',
  'workerSessions',
  'workerUiPreferences',
  'workerMenuLayouts',
  'configurationSnapshots',
  'customerContacts',
  'businessDays',
  'canonicalDayVerifications',
  'orders',
  'posReceiptIdentities',
  'expenses',
  'inventoryItems',
  'inventoryMovements',
  'inventoryCostState',
  'inventoryCostRevisions',
  'inventorySyncCursor',
  'orderLifecycleSyncCursor',
  'reconciliations',
  'auditEvents',
  'outboxEvents',
  'outboxReadIndexMetadata',
  'whatsappConversations',
  'whatsappMessages',
  'whatsappQuickReplies',
  'whatsappOrderLinks',
  'whatsappDrafts',
] as const;

export type IndexedDbStoreName = (typeof INDEXED_DB_STORES)[number];

interface IndexedDbMigration {
  readonly version: number;
  readonly name: string;
  apply(database: IDBDatabase, transaction: IDBTransaction): void;
}

function legacyWorkerMenuLayout(
  preference: Record<string, unknown>,
  configuration: Record<string, unknown> | null,
): Record<string, unknown> {
  const shopId = typeof preference['shopId'] === 'string' ? preference['shopId'] : '';
  const workerId = typeof preference['workerId'] === 'string' ? preference['workerId'] : '';
  const rawCategories = Array.isArray(configuration?.['categories'])
    ? configuration['categories']
    : [];
  const rawProducts = Array.isArray(configuration?.['products']) ? configuration['products'] : [];
  const validCategories = new Set<string>();
  for (const value of rawCategories) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const category = value as Record<string, unknown>;
    if (
      category['shopId'] === shopId &&
      category['active'] === true &&
      typeof category['id'] === 'string'
    ) {
      validCategories.add(category['id']);
    }
  }

  const productCategory = new Map<string, string>();
  for (const value of rawProducts) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const product = value as Record<string, unknown>;
    if (
      product['shopId'] === shopId &&
      product['active'] === true &&
      typeof product['id'] === 'string' &&
      typeof product['categoryId'] === 'string' &&
      validCategories.has(product['categoryId'])
    ) {
      productCategory.set(product['id'], product['categoryId']);
    }
  }

  const categoryOrder = (
    Array.isArray(preference['categoryOrder']) ? preference['categoryOrder'] : []
  )
    .filter((value): value is string => typeof value === 'string')
    .filter((value, index, values) => values.indexOf(value) === index)
    .filter((value) => validCategories.size === 0 || validCategories.has(value));

  const productOrderByCategory: Record<string, string[]> = {};
  for (const productId of Array.isArray(preference['productOrder'])
    ? preference['productOrder']
    : []) {
    if (typeof productId !== 'string') continue;
    const categoryId = productCategory.get(productId);
    if (categoryId === undefined) continue;
    (productOrderByCategory[categoryId] ??= []).push(productId);
  }

  const serverVersion = preference['serverVersion'];
  return {
    id: `${shopId}:${workerId}`,
    shopId,
    workerId,
    categoryOrder,
    categoryAlignment:
      preference['categoryAlignment'] === 'center' || preference['categoryAlignment'] === 'right'
        ? preference['categoryAlignment']
        : 'left',
    productOrderByCategory,
    layoutVersion:
      typeof serverVersion === 'number' && Number.isSafeInteger(serverVersion) && serverVersion >= 0
        ? serverVersion
        : 0,
    updatedAt:
      typeof preference['updatedAt'] === 'string'
        ? preference['updatedAt']
        : new Date(0).toISOString(),
    syncState: preference['syncState'] === 'DIRTY' ? 'DIRTY' : 'CLEAN',
  };
}

const MIGRATIONS: readonly IndexedDbMigration[] = [
  {
    version: 1,
    name: 'initial_operations_schema',
    apply(database) {
      const shops = database.createObjectStore('shops', { keyPath: 'id' });
      shops.createIndex('active', 'active');

      const devices = database.createObjectStore('devices', { keyPath: 'id' });
      devices.createIndex('shopId', 'shopId');

      const workers = database.createObjectStore('workers', { keyPath: 'id' });
      workers.createIndex('shopId', 'shopId');

      database.createObjectStore('workerSessions', { keyPath: 'id' });
      database.createObjectStore('configurationSnapshots', { keyPath: 'shopId' });

      const customerContacts = database.createObjectStore('customerContacts', { keyPath: 'id' });
      customerContacts.createIndex('shopPhone', ['shopId', 'normalizedPhone'], { unique: true });

      const businessDays = database.createObjectStore('businessDays', { keyPath: 'id' });
      businessDays.createIndex('shopStatus', ['shopId', 'status']);

      const orders = database.createObjectStore('orders', { keyPath: 'id' });
      orders.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], { unique: true });
      orders.createIndex('businessDayStatus', ['businessDayId', 'status']);

      const expenses = database.createObjectStore('expenses', { keyPath: 'id' });
      expenses.createIndex('businessDayId', 'businessDayId');

      const inventoryItems = database.createObjectStore('inventoryItems', { keyPath: 'id' });
      inventoryItems.createIndex('shopTrackingMode', ['shopId', 'trackingMode']);

      const inventoryMovements = database.createObjectStore('inventoryMovements', {
        keyPath: 'id',
      });
      inventoryMovements.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], {
        unique: true,
      });

      const reconciliations = database.createObjectStore('reconciliations', { keyPath: 'id' });
      reconciliations.createIndex('shopBusinessDay', ['shopId', 'businessDayId'], { unique: true });

      database.createObjectStore('auditEvents', { keyPath: 'id' });

      const outbox = database.createObjectStore('outboxEvents', { keyPath: 'id' });
      outbox.createIndex('shopIdempotency', ['shopId', 'idempotencyKey'], { unique: true });
      outbox.createIndex('deliveredAt', 'deliveredAt');
    },
  },
  {
    version: 2,
    name: 'operational_query_and_outbox_dependency_indexes',
    apply(_database, transaction) {
      transaction.objectStore('workerSessions').createIndex('businessDayId', 'businessDayId');
      transaction
        .objectStore('orders')
        .createIndex('businessDayCreatedAt', ['businessDayId', 'createdAt']);
      transaction
        .objectStore('expenses')
        .createIndex('businessDayCreatedAt', ['businessDayId', 'createdAt']);
      transaction.objectStore('inventoryItems').createIndex('shopId', 'shopId');
      const movements = transaction.objectStore('inventoryMovements');
      movements.createIndex('orderCreatedAt', ['orderId', 'createdAt']);
      movements.createIndex('itemCreatedAt', ['itemId', 'createdAt']);
      movements.createIndex('compensatesMovementId', 'compensatesMovementId');
      const outbox = transaction.objectStore('outboxEvents');
      outbox.createIndex('createdAt', 'createdAt');
      outbox.createIndex('aggregateStream', [
        'shopId',
        'aggregateType',
        'aggregateId',
        'aggregateRevision',
      ]);
    },
  },
  {
    version: 3,
    name: 'worker_ui_preferences',
    apply(database) {
      database.createObjectStore('workerUiPreferences', { keyPath: 'id' });
    },
  },
  {
    version: 4,
    name: 'worker_menu_layouts',
    apply(database, transaction) {
      const layouts = database.createObjectStore('workerMenuLayouts', { keyPath: 'id' });
      const preferences = transaction.objectStore('workerUiPreferences');
      const configurations = transaction.objectStore('configurationSnapshots');
      const cursorRequest = preferences.openCursor();
      cursorRequest.addEventListener('success', () => {
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        if (
          typeof cursor.value !== 'object' ||
          cursor.value === null ||
          Array.isArray(cursor.value)
        ) {
          cursor.continue();
          return;
        }
        const preference = cursor.value as Record<string, unknown>;
        const shopId = preference['shopId'];
        if (typeof shopId !== 'string') {
          cursor.continue();
          return;
        }
        const configurationRequest = configurations.get(shopId);
        configurationRequest.addEventListener(
          'success',
          () => {
            const configuration =
              typeof configurationRequest.result === 'object' &&
              configurationRequest.result !== null &&
              !Array.isArray(configurationRequest.result)
                ? (configurationRequest.result as Record<string, unknown>)
                : null;
            layouts.put(legacyWorkerMenuLayout(preference, configuration));
          },
          { once: true },
        );
        cursor.continue();
      });
    },
  },
  {
    version: 5,
    name: 'whatsapp_local_cache',
    apply(database) {
      const conversations = database.createObjectStore('whatsappConversations', { keyPath: 'id' });
      conversations.createIndex('shopLastMessage', ['shopId', 'lastMessageAt', 'id']);

      const messages = database.createObjectStore('whatsappMessages', { keyPath: 'id' });
      messages.createIndex('shopConversationCreated', [
        'shopId',
        'conversationId',
        'createdAt',
        'id',
      ]);

      const quickReplies = database.createObjectStore('whatsappQuickReplies', { keyPath: 'id' });
      quickReplies.createIndex('shopId', 'shopId');

      const orderLinks = database.createObjectStore('whatsappOrderLinks', {
        keyPath: ['shopId', 'conversationId', 'orderId'],
      });
      orderLinks.createIndex('shopConversation', ['shopId', 'conversationId']);

      database.createObjectStore('whatsappDrafts', {
        keyPath: ['shopId', 'conversationId'],
      });
    },
  },
  {
    version: 6,
    name: 'inventory_convergence_state',
    apply(database) {
      const costs = database.createObjectStore('inventoryCostState', { keyPath: 'itemId' });
      costs.createIndex('shopId', 'shopId');
      database.createObjectStore('inventorySyncCursor', { keyPath: 'shopId' });
    },
  },
  {
    version: 7,
    name: 'order_lifecycle_convergence_state',
    apply(database) {
      database.createObjectStore('orderLifecycleSyncCursor', { keyPath: 'shopId' });
    },
  },
  {
    version: 8,
    name: 'preserve_outbox_quarantine_evidence',
    apply() {
      // Version 8 was briefly exercised during pre-production recovery work.
      // Keep the version monotonic, but never delete quarantined operations:
      // they remain visible until they are explicitly reconciled.
    },
  },
  {
    version: 9,
    name: 'retry_pending_events_after_live_sync_recovery',
    apply(_database, transaction) {
      const outbox = transaction.objectStore('outboxEvents');
      const cursorRequest = outbox.openCursor();
      cursorRequest.addEventListener('success', () => {
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        const event = cursor.value as Record<string, unknown>;
        if (
          event['deliveredAt'] === null &&
          (event['quarantinedAt'] === null || event['quarantinedAt'] === undefined) &&
          event['nextAttemptAt'] !== null &&
          event['nextAttemptAt'] !== undefined
        ) {
          cursor.update({
            ...event,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
          });
        }
        cursor.continue();
      });
    },
  },
  {
    version: 10,
    name: 'retry_legacy_order_lifecycle_after_origin_recovery',
    apply(_database, transaction) {
      const recoverableLifecycleEvents = new Set([
        'ORDER_MARKED_DONE',
        'ORDER_CANCELLED',
        'ORDER_RETURNED',
        'ORDER_REOPENED',
      ]);
      const outbox = transaction.objectStore('outboxEvents');
      const allRequest = outbox.getAll();
      allRequest.addEventListener('success', () => {
        const events = allRequest.result as Record<string, unknown>[];
        const recoverableDayIds = new Set(
          events
            .filter((event) => {
              const eventType = event['eventType'];
              return (
                event['deliveredAt'] === null &&
                typeof event['quarantinedAt'] === 'string' &&
                event['lastError'] === 'Remote outbox endpoint rejected event with HTTP 400.' &&
                typeof eventType === 'string' &&
                recoverableLifecycleEvents.has(eventType)
              );
            })
            .map((event) => event['businessDayId'])
            .filter((value): value is string => typeof value === 'string'),
        );
        if (recoverableDayIds.size === 0) return;

        const precedence = (eventType: unknown): number => {
          if (eventType === 'BUSINESS_DAY_STARTED') return 0;
          if (eventType === 'WORKER_SIGNED_IN' || eventType === 'WORKER_SWITCHED') return 1;
          if (eventType === 'ORDER_PLACED') return 2;
          if (typeof eventType === 'string' && eventType.startsWith('ORDER_')) return 4;
          if (eventType === 'RECONCILIATION_RECORDED') return 5;
          if (eventType === 'BUSINESS_DAY_CLOSED') return 6;
          if (eventType === 'WORKER_SIGNED_OUT') return 7;
          return 3;
        };
        let recoveryTime = Math.max(
          ...events.map((event) => Date.parse(String(event['createdAt']))).filter(Number.isFinite),
          0,
        );
        const recoveryStream = events
          .filter(
            (event) =>
              event['deliveredAt'] === null &&
              recoverableDayIds.has(String(event['businessDayId'])),
          )
          .sort((left, right) => {
            const byPrecedence = precedence(left['eventType']) - precedence(right['eventType']);
            if (byPrecedence !== 0) return byPrecedence;
            return String(left['createdAt']).localeCompare(String(right['createdAt']));
          });
        for (const event of recoveryStream) {
          const originalCreatedAt = String(event['createdAt']);
          const quarantinedAt = event['quarantinedAt'];
          const reason = event['lastError'];
          recoveryTime += 1;
          outbox.put({
            ...event,
            createdAt: new Date(recoveryTime).toISOString(),
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            deliveredAt: null,
            quarantinedAt: null,
            permanentFailureReason: null,
            blockedByEventId: null,
            recoveryEvidence: {
              quarantinedAt: typeof quarantinedAt === 'string' ? quarantinedAt : null,
              reason: typeof reason === 'string' ? reason : null,
              originalCreatedAt,
              migration: 10,
            },
          });
        }
      });
    },
  },
  {
    version: 11,
    name: 'retry_already_closed_day_convergence',
    apply(_database, transaction) {
      const outbox = transaction.objectStore('outboxEvents');
      const cursorRequest = outbox.openCursor();
      cursorRequest.addEventListener('success', () => {
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        const event = cursor.value as Record<string, unknown>;
        const evidence = event['recoveryEvidence'];
        const migratedByLegacyReplay =
          typeof evidence === 'object' &&
          evidence !== null &&
          !Array.isArray(evidence) &&
          (evidence as Record<string, unknown>)['migration'] === 10;
        if (
          migratedByLegacyReplay &&
          event['eventType'] === 'BUSINESS_DAY_CLOSED' &&
          event['deliveredAt'] === null &&
          typeof event['quarantinedAt'] === 'string' &&
          event['lastError'] ===
            'Canonical Business Day identity is incompatible with this event. Preserve the local queue and inspect the original day and shop before an explicit, audited recovery.'
        ) {
          cursor.update({
            ...event,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            quarantinedAt: null,
            permanentFailureReason: null,
            blockedByEventId: null,
          });
        }
        cursor.continue();
      });
    },
  },
  {
    version: 12,
    name: 'retire_preproduction_v10_recovery_artifacts',
    apply(_database, transaction) {
      const outbox = transaction.objectStore('outboxEvents');
      const cursorRequest = outbox.openCursor();
      cursorRequest.addEventListener('success', () => {
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        const event = cursor.value as Record<string, unknown>;
        const evidence = event['recoveryEvidence'];
        const migratedByLegacyReplay =
          typeof evidence === 'object' &&
          evidence !== null &&
          !Array.isArray(evidence) &&
          (evidence as Record<string, unknown>)['migration'] === 10;
        if (
          migratedByLegacyReplay &&
          event['deliveredAt'] === null &&
          typeof event['quarantinedAt'] === 'string'
        ) {
          const retiredAt = new Date().toISOString();
          cursor.update({
            ...event,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            deliveredAt: retiredAt,
            quarantinedAt: null,
            permanentFailureReason: null,
            blockedByEventId: null,
            recoveryEvidence: {
              ...(evidence as Record<string, unknown>),
              retiredAt,
              retirementReason: 'PREPRODUCTION_V10_RECOVERY_RETIRED',
            },
          });
        }
        cursor.continue();
      });
    },
  },
  {
    version: 13,
    name: 'retry_order_placement_after_configuration_snapshot_recovery',
    apply(_database, transaction) {
      const outbox = transaction.objectStore('outboxEvents');
      const cursorRequest = outbox.openCursor();
      cursorRequest.addEventListener('success', () => {
        const cursor = cursorRequest.result;
        if (cursor === null) return;
        const event = cursor.value as Record<string, unknown>;
        const evidence = event['recoveryEvidence'];
        const evidenceRecord =
          typeof evidence === 'object' && evidence !== null && !Array.isArray(evidence)
            ? (evidence as Record<string, unknown>)
            : null;
        if (
          event['eventType'] === 'ORDER_PLACED' &&
          event['deliveredAt'] === null &&
          typeof event['quarantinedAt'] === 'string' &&
          event['lastError'] === 'Remote outbox endpoint rejected event with HTTP 400.' &&
          evidenceRecord?.['migration'] !== 10 &&
          evidenceRecord?.['migration'] !== 13
        ) {
          cursor.update({
            ...event,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            quarantinedAt: null,
            permanentFailureReason: null,
            blockedByEventId: null,
            recoveryEvidence: {
              ...(evidenceRecord ?? {}),
              migration: 13,
              quarantinedAt: event['quarantinedAt'],
              reason: event['lastError'],
            },
          });
        }
        cursor.continue();
      });
    },
  },
  {
    version: 14,
    name: 'durable_outbox_append_order',
    apply(_database, transaction) {
      // Existing records never recorded insertion order; leave them byte-for-byte unchanged.
      transaction
        .objectStore('outboxEvents')
        .createIndex('appendOrdinal', 'appendOrdinal', { unique: true });
    },
  },
  {
    version: 15,
    name: 'sparse_outbox_read_indexes',
    apply(database, transaction) {
      const outbox = transaction.objectStore('outboxEvents');
      outbox.createIndex('outstandingAt', 'outstandingAt');
      outbox.createIndex('shopOutstandingAt', ['shopId', 'outstandingAt']);
      outbox.createIndex('shopDeliveredAt', ['shopId', 'deliveredAt']);
      // Backfill runs in the first open transaction after all prior migration
      // cursor updates have committed, avoiding races on multi-version upgrades.
      database.createObjectStore('outboxReadIndexMetadata', { keyPath: 'id' });
    },
  },
  {
    version: 16,
    name: 'canonical_inventory_cost_revisions',
    apply(database) {
      database.createObjectStore('inventoryCostRevisions', { keyPath: 'itemId' });
    },
  },
  {
    version: 17,
    name: 'canonical_business_day_verification',
    apply(database) {
      database.createObjectStore('canonicalDayVerifications', { keyPath: 'dayId' });
    },
  },
  {
    version: 18,
    name: 'visible_pos_receipt_identity',
    apply(database, transaction) {
      const identities = database.createObjectStore('posReceiptIdentities', {
        keyPath: ['shopId', 'businessDayId', 'number'],
      });
      const request = transaction.objectStore('orders').openCursor();
      request.addEventListener('success', () => {
        const cursor = request.result;
        if (cursor === null) return;
        const order = cursor.value as Record<string, unknown>;
        if (order.source === 'POS')
          identities.add({
            shopId: order.shopId,
            businessDayId: order.businessDayId,
            number: order.posOrderNumber ?? order.displayOrderNo,
            orderId: order.id,
          });
        cursor.continue();
      });
    },
  },
];

export function indexedDbMigrationVersions(): readonly number[] {
  return MIGRATIONS.map((migration) => migration.version);
}

export function applyIndexedDbMigrations(
  database: IDBDatabase,
  transaction: IDBTransaction,
  oldVersion: number,
  newVersion: number,
): void {
  if (!Number.isSafeInteger(oldVersion) || oldVersion < 0) {
    throw new RangeError('IndexedDB old version must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(newVersion) || newVersion < oldVersion) {
    throw new RangeError('IndexedDB new version must be a safe integer at least oldVersion.');
  }
  for (let version = oldVersion + 1; version <= newVersion; version += 1) {
    const migration = MIGRATIONS.find((candidate) => candidate.version === version);
    if (migration === undefined) {
      throw new Error(`IndexedDB migration v${version} is missing; refusing to skip schema state.`);
    }
    migration.apply(database, transaction);
  }
}
