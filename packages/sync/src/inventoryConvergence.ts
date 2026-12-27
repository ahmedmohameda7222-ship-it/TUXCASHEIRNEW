import {
  instant,
  parseEntityId,
  parseStoredCatalogId,
  stockQuantityMicros,
  inventoryUnitIdentity,
  inventoryUnitFactor,
  isStandardInventoryUnit,
  type EntityId,
  type InventoryItem,
  type InventoryMovement,
  type InventoryMovementId,
  type InventoryMovementType,
  type OrderId,
  type ShopId,
  type WorkerId,
  type BusinessDayId,
} from '@tux/domain';
import type { OperationsDatabase } from '@tux/persistence';

const MOVEMENT_TYPES = new Set<InventoryMovementType>([
  'ORDER_RESERVATION',
  'ORDER_RESERVATION_RELEASE',
  'ORDER_CONSUMPTION',
  'ORDER_CONSUMPTION_REVERSAL',
  'CANCEL_RESTOCK',
  'BULK_UNIT_FINISHED',
  'BULK_STOCK_RECEIVED',
  'UNDO_BULK_UNIT_FINISHED',
  'UNDO_BULK_STOCK_RECEIVED',
  'ADMIN_ADJUSTMENT',
  'WASTE',
  'STOCKTAKE_ADJUSTMENT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'PURCHASE_RECEIPT',
  'PURCHASE_RETURN',
]);

export interface InventoryCostProjection {
  readonly itemId: InventoryItem['id'];
  readonly weightedUnitCostMinor: number;
}

export interface InventoryConvergencePage {
  readonly shopId: ShopId;
  readonly items: readonly InventoryItem[];
  readonly movements: readonly InventoryMovement[];
  readonly costs: readonly InventoryCostProjection[];
  /** Optional for compatibility with old feeds. Absence means no cost invalidation. */
  readonly unknownCostItemIds?: readonly InventoryItem['id'][];
  readonly costVersions?: readonly { itemId: InventoryItem['id']; version: number }[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface InventoryFeedTransport {
  pull(shopId: ShopId, cursor: string | null): Promise<InventoryConvergencePage>;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
  return value;
}

function safeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`${label} must be a safe integer.`);
  }
  return value;
}

function nonNegativeFinite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative finite number.`);
  }
  return value;
}

function nullableEntityId<Id extends EntityId>(value: unknown, label: string): Id | null {
  if (value === null) return null;
  return parseEntityId<Id>(stringValue(value, label));
}

function parseMovement(value: unknown): InventoryMovement {
  const source = object(value, 'Inventory feed movement');
  const type = stringValue(source['movementType'], 'Inventory movement type');
  if (!MOVEMENT_TYPES.has(type as InventoryMovementType)) {
    throw new TypeError('Inventory feed movement type is unsupported.');
  }
  const rawCost = source['unitCostMinor'];
  const unitCostMinor =
    rawCost === null || rawCost === undefined
      ? undefined
      : nonNegativeFinite(rawCost, 'Inventory movement unit cost');
  return {
    id: parseEntityId<InventoryMovementId>(stringValue(source['id'], 'Inventory movement id')),
    shopId: parseEntityId<ShopId>(stringValue(source['shopId'], 'Inventory movement shop')),
    businessDayId: nullableEntityId<BusinessDayId>(
      source['businessDayId'],
      'Inventory movement Business Day',
    ),
    itemId: parseStoredCatalogId<InventoryItem['id']>(
      stringValue(source['itemId'], 'Inventory movement item'),
    ),
    movementType: type as InventoryMovementType,
    quantityDeltaMicros: stockQuantityMicros(
      safeInteger(source['quantityDeltaMicros'], 'Inventory quantity delta'),
    ),
    reservedDeltaMicros: stockQuantityMicros(
      safeInteger(source['reservedDeltaMicros'] ?? 0, 'Inventory reservation delta'),
    ),
    idempotencyKey: stringValue(source['idempotencyKey'], 'Inventory idempotency key'),
    workerId: nullableEntityId<WorkerId>(source['workerId'], 'Inventory worker'),
    ...(unitCostMinor === undefined ? {} : { unitCostMinor }),
    orderId: nullableEntityId<OrderId>(source['orderId'], 'Inventory order'),
    createdAt: instant(stringValue(source['createdAt'], 'Inventory movement timestamp')),
    compensatesMovementId: nullableEntityId<InventoryMovementId>(
      source['compensatesMovementId'],
      'Inventory compensating movement',
    ),
  };
}

function parseItem(value: unknown): InventoryItem {
  const source = object(value, 'Inventory feed item');
  const trackingMode = source['trackingMode'];
  if (trackingMode !== 'RECIPE_TRACKED' && trackingMode !== 'BULK_MANUAL') {
    throw new TypeError('Inventory feed tracking mode is unsupported.');
  }
  if (typeof source['active'] !== 'boolean')
    throw new TypeError('Inventory item active is invalid.');
  const threshold = source['lowStockThresholdMicros'];
  if (
    threshold !== undefined &&
    threshold !== null &&
    safeInteger(threshold, 'Inventory low-stock threshold') < 0
  )
    throw new TypeError('Inventory low-stock threshold must be non-negative.');
  const unitLabel = stringValue(source['unitLabel'], 'Inventory item unit');
  const rawConversions = source['unitConversions'];
  if (rawConversions !== undefined && !Array.isArray(rawConversions))
    throw new TypeError('Inventory units must be an array.');
  const seen = new Set<string>();
  const unitConversions =
    rawConversions === undefined
      ? undefined
      : rawConversions.flatMap((raw) => {
          const row = object(raw, 'Inventory unit');
          const purchaseUnitLabel = stringValue(row['purchaseUnitLabel'], 'Inventory unit label');
          const baseMicrosPerPurchaseUnit = safeInteger(
            row['baseMicrosPerPurchaseUnit'],
            'Inventory unit factor',
          );
          const identity = inventoryUnitIdentity(purchaseUnitLabel);
          if (row['active'] !== true || baseMicrosPerPurchaseUnit <= 0)
            throw new TypeError('Inventory unit is invalid.');
          if (
            isStandardInventoryUnit(purchaseUnitLabel) ||
            inventoryUnitIdentity(unitLabel) === identity
          ) {
            if (inventoryUnitFactor(unitLabel, purchaseUnitLabel) !== baseMicrosPerPurchaseUnit)
              throw new TypeError('Inventory standard unit is invalid.');
            // Old matching explicit standard rows are redundant, not custom definitions.
            return [];
          }
          if (seen.has(identity)) throw new TypeError('Inventory unit is ambiguous.');
          seen.add(identity);
          return [{ purchaseUnitLabel, baseMicrosPerPurchaseUnit, active: true }];
        });
  return {
    ...(threshold === undefined ? {} : { lowStockThresholdMicros: threshold as number | null }),
    ...(unitConversions === undefined ? {} : { unitConversions }),
    id: parseStoredCatalogId<InventoryItem['id']>(stringValue(source['id'], 'Inventory item id')),
    shopId: parseEntityId<ShopId>(stringValue(source['shopId'], 'Inventory item shop')),
    name: stringValue(source['name'], 'Inventory item name'),
    unitLabel,
    trackingMode,
    active: source['active'],
  };
}

export interface HttpInventoryFeedTransportOptions {
  readonly endpoint: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly headerProvider?: () =>
    Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  readonly fetcher?: typeof fetch;
}

export class HttpInventoryFeedTransport implements InventoryFeedTransport {
  readonly #endpoint: string;
  readonly #headers: Readonly<Record<string, string>>;
  readonly #headerProvider:
    (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>) | null;
  readonly #fetcher: typeof fetch;

  constructor(options: HttpInventoryFeedTransportOptions) {
    const url = new URL(options.endpoint);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !loopback) {
      throw new TypeError('Inventory feed endpoint must use HTTPS outside loopback development.');
    }
    this.#endpoint = url.toString();
    this.#headers = options.headers ?? {};
    this.#headerProvider = options.headerProvider ?? null;
    this.#fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  }

  async pull(shopId: ShopId, cursor: string | null): Promise<InventoryConvergencePage> {
    const target = new URL(this.#endpoint);
    target.searchParams.set('shopId', shopId);
    if (cursor !== null) target.searchParams.set('cursor', cursor);
    const dynamicHeaders = (await this.#headerProvider?.()) ?? {};
    const sameOrigin =
      typeof globalThis.location !== 'undefined' && target.origin === globalThis.location.origin;
    const response = await this.#fetcher(target, {
      method: 'GET',
      headers: { accept: 'application/json', ...this.#headers, ...dynamicHeaders },
      ...(sameOrigin ? { credentials: 'same-origin' as const } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Inventory convergence request failed with HTTP ${response.status}.`);
    }
    const source = object(await response.json(), 'Inventory convergence response');
    const responseShopId = parseEntityId<ShopId>(
      stringValue(source['shopId'], 'Inventory convergence shop'),
    );
    const rawItems = source['items'];
    const rawMovements = source['movements'];
    const rawCosts = source['costs'];
    if (!Array.isArray(rawItems) || !Array.isArray(rawMovements) || !Array.isArray(rawCosts)) {
      throw new TypeError('Inventory convergence response arrays are invalid.');
    }
    const rawUnknownCosts = source['unknownCostItemIds'];
    if (rawUnknownCosts !== undefined && !Array.isArray(rawUnknownCosts))
      throw new TypeError('Inventory unknown cost items must be an array.');
    const rawCostVersions = source['costVersions'];
    if (rawCostVersions !== undefined && !Array.isArray(rawCostVersions))
      throw new TypeError('Inventory cost versions must be an array.');
    const nextCursor =
      source['nextCursor'] === null
        ? null
        : stringValue(source['nextCursor'], 'Inventory convergence cursor');
    if (typeof source['hasMore'] !== 'boolean') {
      throw new TypeError('Inventory convergence hasMore is invalid.');
    }
    return {
      shopId: responseShopId,
      items: rawItems.map(parseItem),
      movements: rawMovements.map(parseMovement),
      costs: rawCosts.map((value) => {
        const row = object(value, 'Inventory convergence cost');
        return {
          itemId: parseStoredCatalogId<InventoryItem['id']>(
            stringValue(row['itemId'], 'Inventory cost item'),
          ),
          weightedUnitCostMinor: nonNegativeFinite(
            row['weightedUnitCostMinor'],
            'Inventory weighted cost',
          ),
        };
      }),
      ...(rawUnknownCosts === undefined
        ? {}
        : {
            unknownCostItemIds: rawUnknownCosts.map((id) =>
              parseStoredCatalogId<InventoryItem['id']>(
                stringValue(id, 'Inventory unknown cost item'),
              ),
            ),
          }),
      ...(rawCostVersions === undefined
        ? {}
        : {
            costVersions: rawCostVersions.map((value) => {
              const row = object(value, 'Inventory cost version');
              return {
                itemId: parseStoredCatalogId<InventoryItem['id']>(
                  stringValue(row['itemId'], 'Inventory cost version item'),
                ),
                version: safeInteger(row['version'], 'Inventory cost version'),
              };
            }),
          }),
      nextCursor,
      hasMore: source['hasMore'],
    };
  }
}

export class InventoryConvergenceService {
  readonly #database: OperationsDatabase;
  readonly #transport: InventoryFeedTransport;

  constructor(database: OperationsDatabase, transport: InventoryFeedTransport) {
    this.#database = database;
    this.#transport = transport;
  }

  async syncShop(shopId: ShopId): Promise<number> {
    let applied = 0;
    for (;;) {
      const cursor = await this.#database.transaction((transaction) =>
        transaction.inventory.getInventorySyncCursor(shopId),
      );
      const page = await this.#transport.pull(shopId, cursor);
      if (page.shopId !== shopId) throw new Error('Inventory convergence shop mismatch.');
      if (page.hasMore && (page.nextCursor === null || page.nextCursor === cursor)) {
        throw new Error('Inventory convergence cursor did not advance.');
      }

      // Validate the entire versioned projection before advancing the cursor.
      // Older servers omit versions and invalidations; never let their unversioned
      // values overwrite a cost already observed from the versioned feed.
      const pageItemIds = new Set(page.items.map((item) => item.id));
      if (page.items.some((item) => item.shopId !== shopId))
        throw new Error('Inventory convergence item shop mismatch.');
      const projectedCosts = new Map<InventoryItem['id'], number | null>();
      for (const cost of page.costs) {
        if (projectedCosts.has(cost.itemId)) throw new Error('Duplicate inventory cost.');
        projectedCosts.set(cost.itemId, cost.weightedUnitCostMinor);
      }
      for (const id of page.unknownCostItemIds ?? []) {
        if (!pageItemIds.has(id) || projectedCosts.has(id))
          throw new Error(
            'Inventory convergence unknown cost item is out of scope or conflicts with known cost.',
          );
        projectedCosts.set(id, null);
      }
      const revisions = new Map<InventoryItem['id'], number>();
      if (page.costVersions !== undefined) {
        for (const row of page.costVersions) {
          if (
            !pageItemIds.has(row.itemId) ||
            !projectedCosts.has(row.itemId) ||
            revisions.has(row.itemId) ||
            !Number.isSafeInteger(row.version) ||
            row.version < 0 ||
            (row.version === 0 && projectedCosts.get(row.itemId) !== null)
          )
            throw new Error('Inventory convergence cost revision is invalid or out of scope.');
          revisions.set(row.itemId, row.version);
        }
        if (revisions.size !== projectedCosts.size || revisions.size !== pageItemIds.size)
          throw new Error('Inventory convergence versioned cost projection is incomplete.');
      } else if (page.unknownCostItemIds !== undefined) {
        throw new Error('Inventory cost invalidation requires a canonical revision.');
      }

      await this.#database.transaction(async (transaction) => {
        for (const item of page.items) {
          if (item.shopId !== shopId) throw new Error('Inventory convergence item shop mismatch.');
          await transaction.inventory.putItem(item);
        }
        for (const movement of page.movements) {
          if (movement.shopId !== shopId) {
            throw new Error('Inventory convergence movement shop mismatch.');
          }
          await transaction.inventory.upsertCanonicalMovement(movement);
        }
        for (const [itemId, cost] of projectedCosts) {
          const revision = revisions.get(itemId);
          const prior = await transaction.inventory.getWeightedUnitCostRevision(shopId, itemId);
          if (prior !== null) {
            if (revision === undefined || revision < prior.version) continue;
            if (revision === prior.version && cost !== prior.weightedUnitCostMinor)
              throw new Error('Inventory convergence cost conflicts at the same revision.');
          }
          if (cost === null) await transaction.inventory.clearWeightedUnitCost(shopId, itemId);
          else await transaction.inventory.putWeightedUnitCost(shopId, itemId, cost);
          if (revision !== undefined)
            await transaction.inventory.putWeightedUnitCostRevision(shopId, itemId, revision, cost);
        }
        // Mark only a complete feed tail as verified; a partially applied page is not fresh.
        await transaction.inventory.setInventorySyncCursor(
          shopId,
          page.nextCursor ?? cursor ?? '0',
          page.hasMore ? null : new Date().toISOString(),
        );
      });
      applied += page.movements.length;
      if (!page.hasMore) break;
    }
    return applied;
  }
}
