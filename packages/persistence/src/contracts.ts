import type {
  AuditEvent,
  BusinessDay,
  BusinessDayId,
  CustomerContact,
  Device,
  DeviceId,
  Expense,
  MoneyMinor,
  ExpenseLedgerRecord,
  Instant,
  InventoryItem,
  InventoryMovement,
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
import type { WorkerUiPreferencesRepository } from './workerUiPreferencesStore';

/** Maximum wall-clock backoff; persisted deadlines beyond it are stale after a clock correction. */
export const OUTBOX_MAX_RETRY_DELAY_MS = 5 * 60_000;

export interface ShopRepository {
  getById(id: ShopId): Promise<Shop | null>;
  put(shop: Shop): Promise<void>;
}
export interface DeviceRepository {
  getById(id: DeviceId): Promise<Device | null>;
  put(device: Device): Promise<void>;
}
export interface WorkerRepository {
  getById(id: WorkerId): Promise<Worker | null>;
  put(worker: Worker): Promise<void>;
}
export interface WorkerSessionRepository {
  listByBusinessDay(id: BusinessDayId): Promise<readonly WorkerSession[]>;
  put(session: WorkerSession): Promise<void>;
}
export interface ConfigurationRepository {
  getForShop(shopId: ShopId): Promise<OperationsConfigurationSnapshot | null>;
  put(snapshot: OperationsConfigurationSnapshot): Promise<void>;
}
export interface CustomerContactRepository {
  getByNormalizedPhone(shopId: ShopId, normalizedPhone: string): Promise<CustomerContact | null>;
  put(contact: CustomerContact): Promise<void>;
}
export interface BusinessDayRepository {
  getCanonicalVerification(id: BusinessDayId): Promise<string | null>;
  getCanonicalPurchaseProjection?(
    id: BusinessDayId,
  ): Promise<{ totalMinor: MoneyMinor; cashMinor: MoneyMinor } | null>;
  putCanonicalPurchaseProjection?(
    id: BusinessDayId,
    projection: { totalMinor: MoneyMinor; cashMinor: MoneyMinor },
  ): Promise<void>;
  putCanonicalVerification(id: BusinessDayId, fingerprint: string): Promise<void>;
  getById(id: BusinessDayId): Promise<BusinessDay | null>;
  getOpenForShop(shopId: ShopId): Promise<BusinessDay | null>;
  put(day: BusinessDay): Promise<void>;
}
export interface OrderRepository {
  getById(id: OrderId): Promise<OrderSnapshot | null>;
  getByIdempotencyKey(shopId: ShopId, idempotencyKey: string): Promise<OrderSnapshot | null>;
  listByBusinessDay(businessDayId: BusinessDayId): Promise<readonly OrderSnapshot[]>;
  insert(order: OrderSnapshot): Promise<void>;
  updateOperationalState(
    order: OrderSnapshot,
    options?: { readonly settleOnlinePayment: true },
  ): Promise<void>;
  getLifecycleSyncCursor(shopId: ShopId): Promise<string | null>;
  setLifecycleSyncCursor(shopId: ShopId, cursor: string): Promise<void>;
}
export interface ExpenseRepository {
  getById(id: Expense['id']): Promise<ExpenseLedgerRecord | null>;
  listByBusinessDay(id: BusinessDayId): Promise<readonly ExpenseLedgerRecord[]>;
  put(expense: Expense): Promise<void>;
}
export interface InventoryRepository {
  listItemsForShop(shopId: ShopId): Promise<readonly InventoryItem[]>;
  replaceConfigurationItems(shopId: ShopId, items: readonly InventoryItem[]): Promise<void>;
  putItem(item: InventoryItem): Promise<void>;
  getBalance(itemId: InventoryItem['id']): Promise<{
    readonly onHandMicros: number;
    readonly reservedMicros: number;
    readonly availableMicros: number;
  }>;
  appendMovement(movement: InventoryMovement): Promise<void>;
  upsertCanonicalMovement(movement: InventoryMovement): Promise<void>;
  /** Retain the rejected movement and any dependent local Undo as evidence, excluding them from balances. */
  rejectLocalBulkMovement(
    movement: InventoryMovement,
    rejectedAt: Instant,
  ): Promise<readonly InventoryMovement[]>;
  getWeightedUnitCost(itemId: InventoryItem['id']): Promise<number | undefined>;
  putWeightedUnitCost(
    shopId: ShopId,
    itemId: InventoryItem['id'],
    unitCostMinor: number,
  ): Promise<void>;
  /** Unknown canonical cost has no projection row; zero remains an explicit known cost. */
  clearWeightedUnitCost(shopId: ShopId, itemId: InventoryItem['id']): Promise<void>;
  getWeightedUnitCostRevision(
    shopId: ShopId,
    itemId: InventoryItem['id'],
  ): Promise<{ version: number; weightedUnitCostMinor: number | null } | null>;
  putWeightedUnitCostRevision(
    shopId: ShopId,
    itemId: InventoryItem['id'],
    version: number,
    weightedUnitCostMinor: number | null,
  ): Promise<void>;
  getInventorySyncCursor(shopId: ShopId): Promise<string | null>;
  getInventorySyncVerifiedAt(shopId: ShopId): Promise<string | null>;
  setInventorySyncCursor(shopId: ShopId, cursor: string, verifiedAt?: string | null): Promise<void>;
  listMovementsForOrder(orderId: OrderId): Promise<readonly InventoryMovement[]>;
}
export interface ReconciliationRepository {
  put(reconciliation: Reconciliation): Promise<void>;
}
export interface AuditRepository {
  append(event: AuditEvent): Promise<void>;
}
export interface OutboxDeliveryStatus {
  readonly pendingCount: number;
  readonly quarantinedCount: number;
  readonly nextAttemptAt: Instant | null;
  readonly lastError: string | null;
  readonly lastSuccessfulDeliveryAt: Instant | null;
}
export interface OfflineConflictReview {
  readonly conflictId: OutboxEventId;
  readonly events: readonly OutboxEvent[];
}
export interface OutboxRepository {
  append(event: OutboxEvent): Promise<void>;
  getPendingByIdempotencyKey(shopId: ShopId, key: string): Promise<OutboxEvent | null>;
  listOfflineConflictReviews?(shopId?: ShopId): Promise<readonly OfflineConflictReview[]>;
  markOwnerReviewResolved?(id: OutboxEventId, resolvedAt: Instant): Promise<void>;
  hasUnresolvedOwnerReview?(shopId: ShopId, orderId: OrderId): Promise<boolean>;
  listPending(now: Instant, limit: number, shopId?: ShopId): Promise<readonly OutboxEvent[]>;
  getDeliveryStatus(shopId?: ShopId): Promise<OutboxDeliveryStatus>;
  markDelivered(id: OutboxEventId, deliveredAt: Instant): Promise<void>;
  recordFailure(
    id: OutboxEventId,
    attemptCount: number,
    nextAttemptAt: Instant,
    lastError: string,
  ): Promise<void>;
  quarantine(id: OutboxEventId, quarantinedAt: Instant, reason: string): Promise<void>;
  quarantineDependents(
    origin: OutboxEvent,
    quarantinedAt: Instant,
    reason: string,
  ): Promise<number>;
  recoverMissingBusinessDayStart(
    businessDayId: BusinessDayId,
  ): Promise<'RECOVERED' | 'PRESENT' | 'MISSING'>;
  recoverMissingOrderPlacement(orderId: OrderId): Promise<'RECOVERED' | 'PRESENT' | 'MISSING'>;
}

export interface OperationsTransaction {
  readonly shops: ShopRepository;
  readonly devices: DeviceRepository;
  readonly workers: WorkerRepository;
  readonly workerSessions: WorkerSessionRepository;
  readonly workerUiPreferences: WorkerUiPreferencesRepository;
  readonly configuration: ConfigurationRepository;
  readonly customerContacts: CustomerContactRepository;
  readonly businessDays: BusinessDayRepository;
  readonly orders: OrderRepository;
  readonly expenses: ExpenseRepository;
  readonly inventory: InventoryRepository;
  readonly reconciliations: ReconciliationRepository;
  readonly audit: AuditRepository;
  readonly outbox: OutboxRepository;
}

export interface OperationsDatabase {
  transaction<Result>(
    work: (transaction: OperationsTransaction) => Promise<Result>,
  ): Promise<Result>;
}
