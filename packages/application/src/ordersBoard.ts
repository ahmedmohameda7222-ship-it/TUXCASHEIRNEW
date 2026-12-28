import {
  DomainInvariantError,
  ZERO_MONEY,
  canUndoOrderDone,
  cancelActiveOrder,
  dispatchDeliveryOrder,
  markOnlinePickupReady,
  markOrderDone,
  defaultOnlinePaymentSettlement,
  isOnlineCashOrInstaPay,
  preparePaymentParts,
  assertOrderSnapshotIntegrity,
  type PaymentDraft,
  type PaymentId,
  type PaymentPart,
  operationsSyncPayloadJson,
  orderLifecycle,
  parseEntityId,
  returnFailedDelivery,
  stockQuantityMicros,
  undoOrderDone,
  type AuditEvent,
  type AuditEventId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type EntityId,
  type Expense,
  type ExpenseId,
  type Instant,
  type InventoryMovement,
  type InventoryMovementId,
  type JsonValue,
  type OperationsSyncPayloadV1,
  type OrderId,
  type OrderReasonCodeSnapshot,
  type OrderSnapshot,
  type OrderTransitionSyncSnapshotV1,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
  type Worker,
} from '@tux/domain';
import type {
  OperationsDatabase,
  OperationsTransaction,
  OperatorSessionReadModel,
} from '@tux/persistence';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import type { ApplicationError } from './errors';
import { err, ok, type Result } from './result';
import { parseManagedLocalOrderInput, type ManagedLocalOrderCommand } from './managedLocalOrders';
import {
  assertManagedWriterIdentity,
  parseManagedDeliveryInput,
  type ManagedDeliveryCommand,
} from './managedDeliveryCommands';

export interface OrdersBoardRuntime {
  now(): Instant;
  createUuid(): string;
}

export interface CancellationReasonOption {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly version: number;
  readonly scope: 'BUSINESS' | 'SHOP';
}

export interface OrdersBoardSnapshot {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly loadedAt: Instant;
  readonly orders: readonly OrderSnapshot[];
  readonly cancellationReasonMode: 'CONFIGURED' | 'LEGACY_FREE_TEXT';
  readonly cancellationReasons: readonly CancellationReasonOption[];
  readonly returnReasonMode: 'CONFIGURED' | 'LEGACY_FREE_TEXT';
  readonly returnReasons: readonly CancellationReasonOption[];
}

export interface CancelOrderInput {
  readonly orderId: OrderId;
  readonly foodPrepared: boolean;
  /** Legacy free-text fallback for genuinely pre-feature configuration snapshots only. */
  readonly reason: string;
  /** Stable published reason identity required once reason/settings configuration exists. */
  readonly reasonCodeId?: string;
  /** Operator context only; never the canonical reason authority. */
  readonly note?: string;
}

export interface ReturnDeliveryInput {
  readonly orderId: OrderId;
  /** Legacy free-text fallback for genuinely pre-feature configuration snapshots only. */
  readonly reason: string;
  /** Stable published reason identity required once REFUND_RETURN configuration exists. */
  readonly reasonCodeId?: string;
  /** Operator context only; never the canonical reason authority. */
  readonly note?: string;
}

export type OrdersBoardResult = Result<OrdersBoardSnapshot, ApplicationError>;
export type OrderTransitionResult = Result<OrderSnapshot, ApplicationError>;
/** Internal-only first authenticated broker command; never bind directly to untrusted IPC or HTTP. */
export interface VerifiedPrimaryReadyCommand {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly commandId: string;
  readonly kind: 'READY_FOR_PICKUP';
  readonly source: 'SECONDARY';
  readonly requesterDeviceId: DeviceId;
  readonly workerId: WorkerId;
  readonly input: JsonValue;
  readonly serverInputDigest: string;
  readonly expectedOrderRevision: number;
  readonly expectedConfigurationVersion: null;
}
/** First collection only; requested tender is immutable in this stage. */
export interface VerifiedPrimaryDoneCommand extends Omit<
  VerifiedPrimaryReadyCommand,
  'kind' | 'expectedConfigurationVersion'
> {
  readonly kind: 'MARK_DONE';
  readonly expectedConfigurationVersion: number;
}
export interface VerifiedPrimaryLocalPosDoneCommand extends Omit<
  VerifiedPrimaryDoneCommand,
  'source' | 'serverInputDigest'
> {
  readonly source: 'LOCAL';
  readonly serverInputDigest: null;
}
export interface PrimaryReadyCommandOutcome {
  readonly status: 'COMMITTED_LOCALLY' | 'REPLAYED_LOCALLY';
  readonly outcome: JsonValue;
  readonly receipts: readonly {
    readonly eventId: string;
    readonly writerSequence: number;
    readonly payloadDigest: string;
  }[];
}
interface PrimaryReadyExecutor {
  executePrimaryCommand(
    command:
      | VerifiedPrimaryReadyCommand
      | VerifiedPrimaryDoneCommand
      | VerifiedPrimaryLocalPosDoneCommand
      | ManagedDeliveryCommand
      | ManagedLocalOrderCommand,
    work: (transaction: OperationsTransaction) => Promise<JsonValue>,
  ): Promise<PrimaryReadyCommandOutcome>;
}

interface MutationContext {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly operator: Worker;
}

function persistenceError(message: string, cause: unknown): ApplicationError {
  return { code: 'LOCAL_PERSISTENCE_ERROR', message, cause };
}

function ownerReviewCompensatedMovementIds(
  movements: readonly InventoryMovement[],
): Set<InventoryMovementId> {
  const result = new Set<InventoryMovementId>();
  for (const compensation of movements) {
    if (
      compensation.movementType !== 'ADMIN_ADJUSTMENT' ||
      !compensation.idempotencyKey.startsWith('owner-review-local-compensation:') ||
      compensation.compensatesMovementId === null
    )
      continue;
    const original = movements.find(
      (movement) => movement.id === compensation.compensatesMovementId,
    );
    if (
      original !== undefined &&
      compensation.idempotencyKey.endsWith(':' + original.id) &&
      original.shopId === compensation.shopId &&
      original.orderId === compensation.orderId &&
      original.itemId === compensation.itemId &&
      original.quantityDeltaMicros === -compensation.quantityDeltaMicros &&
      (original.reservedDeltaMicros ?? 0) === -(compensation.reservedDeltaMicros ?? 0)
    ) {
      result.add(original.id);
    }
  }
  return result;
}
function reviewKey(order: OrderSnapshot, key: string): string {
  const generation = orderLifecycle(order).ownerReviewGeneration;
  return generation === undefined ? key : `${key}:owner-review:${generation}`;
}
function transitionError(cause: unknown): ApplicationError {
  if (cause instanceof DomainInvariantError) {
    return { code: 'CONFLICT_ERROR', message: cause.message, cause };
  }
  return persistenceError('The order state change could not be committed locally.', cause);
}

function itemSummary(order: OrderSnapshot): string {
  return order.items.map((item) => `${item.quantity}× ${item.productName}`).join(', ');
}

function activeReservationByItem(
  movements: readonly InventoryMovement[],
): Map<InventoryMovement['itemId'], number> {
  const reserved = new Map<InventoryMovement['itemId'], number>();
  for (const movement of movements) {
    const next = (reserved.get(movement.itemId) ?? 0) + (movement.reservedDeltaMicros ?? 0);
    if (!Number.isSafeInteger(next)) {
      throw new DomainInvariantError(
        'Order inventory reservation exceeded the safe integer range.',
      );
    }
    reserved.set(movement.itemId, next);
  }
  return reserved;
}

export class OperationsOrdersBoardService {
  readonly #database: OperationsDatabase;
  readonly #readModel: OperatorSessionReadModel;
  readonly #runtime: OrdersBoardRuntime;
  readonly #coordinator: ApplicationCommandCoordinator;

  constructor(
    database: OperationsDatabase,
    readModel: OperatorSessionReadModel,
    runtime: OrdersBoardRuntime,
    coordinator = new ApplicationCommandCoordinator(),
  ) {
    this.#database = database;
    this.#readModel = readModel;
    this.#runtime = runtime;
    this.#coordinator = coordinator;
  }

  async loadBoard(): Promise<OrdersBoardResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const shops = await this.#readModel.listActiveShops();
        const shop = shops.length === 1 ? shops[0] : undefined;
        if (shop === undefined) {
          return err({
            code: 'CONFLICT_ERROR',
            message: 'This device is not assigned to exactly one active shop.',
          });
        }
        const snapshot = await this.#database.transaction(async (transaction) => {
          const day = await transaction.businessDays.getOpenForShop(shop.id);
          if (day === null || day.status !== 'OPEN') return null;
          const orders = await transaction.orders.listByBusinessDay(day.id);
          const configuration = await transaction.configuration.getForShop(shop.id);
          const reasonCodes = configuration?.reasonCodes ?? [];
          const cancellationReasons: CancellationReasonOption[] = reasonCodes
            .filter((reason) => reason.active && reason.family === 'CANCELLATION')
            .map((reason) => ({
              id: reason.id,
              key: reason.key,
              label: reason.label,
              version: reason.version,
              scope: reason.scope,
            }));
          const returnReasons: CancellationReasonOption[] = reasonCodes
            .filter((reason) => reason.active && reason.family === 'REFUND_RETURN')
            .map((reason) => ({
              id: reason.id,
              key: reason.key,
              label: reason.label,
              version: reason.version,
              scope: reason.scope,
            }));
          const configuredReasonAuthority = cancellationReasons.length > 0;
          const configuredReturnReasonAuthority = returnReasons.length > 0;
          return {
            shopId: shop.id,
            businessDayId: day.id,
            loadedAt: this.#runtime.now(),
            orders,
            cancellationReasonMode: configuredReasonAuthority ? 'CONFIGURED' : 'LEGACY_FREE_TEXT',
            cancellationReasons,
            returnReasonMode: configuredReturnReasonAuthority ? 'CONFIGURED' : 'LEGACY_FREE_TEXT',
            returnReasons,
          } satisfies OrdersBoardSnapshot;
        });
        return snapshot === null
          ? err({ code: 'CONFLICT_ERROR', message: 'No active Business Day.' })
          : ok(snapshot);
      } catch (cause) {
        return err(persistenceError('Could not load the local Orders Board.', cause));
      }
    });
  }

  async dispatchDelivery(orderId: OrderId): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#dispatchDeliveryInTransaction(transaction, context, now, orderId),
    );
  }

  async #dispatchDeliveryInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    orderId: OrderId,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, orderId);
    const updated = dispatchDeliveryOrder(order, now);
    const transition = this.#transition('ORDER_DISPATCHED', order, updated, context.operator, now);
    await transaction.orders.updateOperationalState(updated);
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'ORDER_DISPATCHED', {
        fromStatus: 'ACTIVE',
        toStatus: 'ACTIVE',
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'ORDER_DISPATCHED', transition, [], null),
    );
    return updated;
  }

  async readyForPickup(orderId: OrderId): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#readyForPickupInTransaction(transaction, context, now, orderId),
    );
  }

  /**
   * Staged writer-side adapter. The caller must be the authenticated broker
   * consumer, not a local renderer or untrusted HTTP transport. The exact
   * queued order revision and actor are bound inside the journal transaction.
   * No current application route invokes this method.
   */
  async executeVerifiedPrimaryReady(
    command: VerifiedPrimaryReadyCommand,
  ): Promise<PrimaryReadyCommandOutcome> {
    return this.#executeVerifiedSecondary(command, 'READY_FOR_PICKUP');
  }

  /** Internal staged collection. No arbitrary tender is accepted from a device. */
  async executeVerifiedPrimaryDone(
    command: VerifiedPrimaryDoneCommand,
  ): Promise<PrimaryReadyCommandOutcome> {
    return this.#executeVerifiedSecondary(command, 'MARK_DONE');
  }

  async executeVerifiedPrimaryLocalPosDone(
    command: VerifiedPrimaryLocalPosDoneCommand,
  ): Promise<PrimaryReadyCommandOutcome> {
    return this.#executeVerifiedSecondary(command, 'MARK_DONE');
  }

  /** Authenticated staged broker delivery transition; never bind to untrusted HTTP/IPC. */
  async executeVerifiedPrimaryDeliveryTransition(
    command: ManagedDeliveryCommand,
  ): Promise<PrimaryReadyCommandOutcome> {
    const c = structuredClone(command);
    return this.#coordinator.runExclusive(async () => {
      assertManagedWriterIdentity(c);
      if (!Number.isSafeInteger(c.expectedOrderRevision) || c.expectedOrderRevision < 0)
        throw new DomainInvariantError('Invalid verified delivery revision.');
      const input = parseManagedDeliveryInput(c.kind, c.input);
      const executor = this.#database as OperationsDatabase & Partial<PrimaryReadyExecutor>;
      if (typeof executor.executePrimaryCommand !== 'function')
        throw Error('Durable primary writer is required.');
      return executor.executePrimaryCommand(c, async (transaction) => {
        const shop = await transaction.shops.getById(c.shopId);
        const actor = await transaction.workers.getById(c.workerId);
        const config = await transaction.configuration.getForShop(c.shopId);
        const verification = await transaction.businessDays.getCanonicalVerification(
          c.businessDayId,
        );
        if (
          !shop?.active ||
          !actor?.active ||
          actor.shopId !== c.shopId ||
          verification?.match(/^(CONFLICT|RECOVERY_ONLY)/)
        )
          throw new DomainInvariantError('Verified delivery worker or day is unavailable.');
        if (config?.version !== c.expectedConfigurationVersion)
          throw new DomainInvariantError('Stale delivery configuration.');
        if (
          c.source === 'LOCAL' &&
          !(await transaction.workerSessions.listByBusinessDay(c.businessDayId)).some(
            (x) => x.workerId === c.workerId && x.endedAt === null,
          )
        )
          throw new DomainInvariantError('Local worker attendance unavailable.');
        const context = { shopId: c.shopId, businessDayId: c.businessDayId, operator: actor };
        const order = await this.#currentOrder(transaction, context, input.orderId);
        if (orderLifecycle(order).revision !== c.expectedOrderRevision)
          throw new DomainInvariantError('Stale delivery order revision.');
        if (
          order.fulfillment.behavior !== 'DELIVERY' ||
          order.source !== 'ONLINE' ||
          !order.onlinePaymentIntent
        )
          throw new DomainInvariantError(
            'Only modern online Delivery is supported by this typed command.',
          );
        const lifecycle = orderLifecycle(order);
        if (
          c.kind === 'MARK_DONE' &&
          (order.status !== 'ACTIVE' ||
            !lifecycle.dispatchedAt ||
            order.onlinePaymentSettlement ||
            order.payments.length)
        )
          throw new DomainInvariantError(
            'Only an active dispatched unpaid Delivery supports collection.',
          );
        const now = this.#runtime.now();
        let updated: OrderSnapshot;
        switch (c.kind) {
          case 'DISPATCH_DELIVERY':
            if (order.onlinePaymentSettlement || order.payments.length)
              throw Error('Cannot dispatch an already settled order.');
            updated = await this.#dispatchDeliveryInTransaction(
              transaction,
              context,
              now,
              input.orderId,
            );
            break;
          case 'MARK_DONE':
            updated = await this.#markDoneInTransaction(transaction, context, now, input.orderId);
            break;
          case 'CANCEL_ORDER': {
            const v = parseManagedDeliveryInput(c.kind, c.input);
            updated = await this.#cancelOrderInTransaction(transaction, context, now, {
              orderId: v.orderId,
              reasonCodeId: v.reasonCodeId,
              reason: '',
              foodPrepared: v.foodPrepared,
              ...(v.note === null ? {} : { note: v.note }),
            });
            break;
          }
          case 'RETURN_DELIVERY': {
            const v = parseManagedDeliveryInput(c.kind, c.input);
            updated = await this.#returnDeliveryInTransaction(transaction, context, now, {
              orderId: v.orderId,
              reasonCodeId: v.reasonCodeId,
              reason: '',
              ...(v.note === null ? {} : { note: v.note }),
            });
            break;
          }
        }
        return { orderId: updated.id, revision: orderLifecycle(updated).revision };
      });
    });
  }

  /** Authenticated primary-only ordinary order transitions, with the
   * same existing domain transactions, not a second payment/stock implementation. */
  async executeVerifiedPrimaryLocalOrderTransition(
    command: ManagedLocalOrderCommand,
  ): Promise<PrimaryReadyCommandOutcome> {
    const c = structuredClone(command);
    return this.#coordinator.runExclusive(async () => {
      if (
        c.source !== 'LOCAL' ||
        c.requesterDeviceId !== c.writerDeviceId ||
        c.serverInputDigest !== null ||
        !Number.isSafeInteger(c.expectedOrderRevision) ||
        c.expectedOrderRevision < 0 ||
        (c.kind === 'READY_FOR_PICKUP'
          ? c.expectedConfigurationVersion !== null
          : typeof c.expectedConfigurationVersion !== 'number' ||
            !Number.isSafeInteger(c.expectedConfigurationVersion) ||
            c.expectedConfigurationVersion < 1)
      )
        throw new DomainInvariantError(
          'Invalid verified primary local order identity, revision or configuration.',
        );
      const input = parseManagedLocalOrderInput(c.kind, c.input);
      const executor = this.#database as OperationsDatabase & Partial<PrimaryReadyExecutor>;
      if (typeof executor.executePrimaryCommand !== 'function')
        throw Error('Durable primary writer is required.');
      return executor.executePrimaryCommand(c, async (transaction) => {
        const shop = await transaction.shops.getById(c.shopId);
        const actor = await transaction.workers.getById(c.workerId);
        const verification = await transaction.businessDays.getCanonicalVerification(
          c.businessDayId,
        );
        if (
          !shop?.active ||
          !actor?.active ||
          actor.shopId !== c.shopId ||
          verification?.match(/^(CONFLICT|RECOVERY_ONLY)/)
        )
          throw new DomainInvariantError('Verified order worker or Business Day unavailable.');
        if (
          !(await transaction.workerSessions.listByBusinessDay(c.businessDayId)).some(
            (x) => x.workerId === c.workerId && x.endedAt === null,
          )
        )
          throw new DomainInvariantError('Local worker attendance unavailable.');
        if (c.kind !== 'READY_FOR_PICKUP') {
          const config = await transaction.configuration.getForShop(c.shopId);
          if (config?.version !== c.expectedConfigurationVersion)
            throw new DomainInvariantError('Stale order configuration.');
        }
        const context = { shopId: c.shopId, businessDayId: c.businessDayId, operator: actor };
        const order = await this.#currentOrder(transaction, context, input.orderId);
        const life = orderLifecycle(order);
        if (life.revision !== c.expectedOrderRevision)
          throw new DomainInvariantError('Stale order revision.');
        const onlinePickup =
          order.source === 'ONLINE' &&
          order.fulfillment.behavior === 'TAKE_AWAY' &&
          order.onlinePaymentIntent !== undefined &&
          order.onlinePaymentSettlement === undefined &&
          order.payments.length === 0;
        const paidPos =
          order.source === 'POS' &&
          ['TAKE_AWAY', 'DINE_IN'].includes(order.fulfillment.behavior) &&
          order.onlinePaymentIntent === undefined &&
          order.onlinePaymentSettlement === undefined &&
          order.payments.length > 0 &&
          order.payments.reduce((sum, p) => sum + p.allocatedMinor, 0) === order.totalMinor;
        const now = this.#runtime.now();
        let updated: OrderSnapshot;
        switch (c.kind) {
          case 'READY_FOR_PICKUP':
            if (!onlinePickup || order.status !== 'ACTIVE')
              throw new DomainInvariantError('Only a modern unpaid online pickup supports Ready.');
            updated = await this.#readyForPickupInTransaction(
              transaction,
              context,
              now,
              input.orderId,
            );
            break;
          case 'MARK_DONE':
            if (!onlinePickup || order.status !== 'ACTIVE' || life.readyForPickupAt == null)
              throw new DomainInvariantError(
                'Only an unpaid ready online pickup supports collection.',
              );
            updated = await this.#markDoneInTransaction(transaction, context, now, input.orderId);
            break;
          case 'CANCEL_ORDER': {
            if (order.status !== 'ACTIVE' || (!paidPos && !onlinePickup))
              throw new DomainInvariantError(
                'Only an active paid POS or unpaid online pickup supports cancellation.',
              );
            const v = parseManagedDeliveryInput('CANCEL_ORDER', c.input);
            updated = await this.#cancelOrderInTransaction(transaction, context, now, {
              orderId: v.orderId,
              reasonCodeId: v.reasonCodeId,
              reason: '',
              foodPrepared: v.foodPrepared,
              ...(v.note === null ? {} : { note: v.note }),
            });
            break;
          }
          case 'UNDO_DONE':
            if (!paidPos || order.status !== 'DONE')
              throw new DomainInvariantError('Only a paid POS order supports this Done undo.');
            updated = await this.#undoDoneInTransaction(transaction, context, now, input.orderId);
            break;
        }
        return { orderId: updated.id, revision: orderLifecycle(updated).revision };
      });
    });
  }

  async #executeVerifiedSecondary(
    command:
      VerifiedPrimaryReadyCommand | VerifiedPrimaryDoneCommand | VerifiedPrimaryLocalPosDoneCommand,
    kind: 'READY_FOR_PICKUP' | 'MARK_DONE',
  ): Promise<PrimaryReadyCommandOutcome> {
    const candidate = structuredClone(command);
    return this.#coordinator.runExclusive(async () => {
      const input = candidate.input;
      if (
        candidate.kind !== kind ||
        (candidate.source === 'LOCAL'
          ? kind !== 'MARK_DONE' ||
            candidate.requesterDeviceId !== candidate.writerDeviceId ||
            candidate.serverInputDigest !== null
          : candidate.source !== 'SECONDARY') ||
        (kind === 'READY_FOR_PICKUP'
          ? candidate.expectedConfigurationVersion !== null
          : typeof candidate.expectedConfigurationVersion !== 'number' ||
            !Number.isSafeInteger(candidate.expectedConfigurationVersion) ||
            candidate.expectedConfigurationVersion < 1) ||
        !Number.isSafeInteger(candidate.expectedOrderRevision) ||
        candidate.expectedOrderRevision < 0 ||
        input === null ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).length !== 1 ||
        !Object.hasOwn(input, 'orderId') ||
        !('orderId' in input) ||
        typeof input.orderId !== 'string'
      )
        throw new DomainInvariantError('Invalid verified secondary command payload.');
      const orderId = parseEntityId<OrderId>(input.orderId);
      const executor = this.#database as OperationsDatabase & Partial<PrimaryReadyExecutor>;
      if (typeof executor.executePrimaryCommand !== 'function')
        throw new DomainInvariantError('Durable primary writer is required.');
      return executor.executePrimaryCommand(candidate, async (transaction) => {
        const shop = await transaction.shops.getById(candidate.shopId),
          actor = await transaction.workers.getById(candidate.workerId);
        if (!shop?.active || !actor?.active || actor.shopId !== candidate.shopId)
          throw new DomainInvariantError('Verified command worker is unavailable.');
        if (
          candidate.source === 'LOCAL' &&
          !(await transaction.workerSessions.listByBusinessDay(candidate.businessDayId)).some(
            (x) => x.workerId === candidate.workerId && x.endedAt === null,
          )
        )
          throw new DomainInvariantError('Local worker attendance unavailable.');
        const verification = await transaction.businessDays.getCanonicalVerification(
          candidate.businessDayId,
        );
        if (verification?.match(/^(CONFLICT|RECOVERY_ONLY)/))
          throw new DomainInvariantError(
            'Business Day recovery required; local events have been preserved.',
          );
        const context = {
          shopId: candidate.shopId,
          businessDayId: candidate.businessDayId,
          operator: actor,
        };
        const order = await this.#currentOrder(transaction, context, orderId);
        if (orderLifecycle(order).revision !== candidate.expectedOrderRevision)
          throw new DomainInvariantError('Stale order revision.');
        let updated: OrderSnapshot;
        if (kind === 'MARK_DONE') {
          const config = await transaction.configuration.getForShop(context.shopId);
          if (config?.version !== candidate.expectedConfigurationVersion)
            throw new DomainInvariantError('Stale settlement configuration.');
          const online =
            order.source === 'ONLINE' &&
            order.fulfillment.behavior === 'TAKE_AWAY' &&
            orderLifecycle(order).readyForPickupAt != null &&
            order.onlinePaymentIntent !== undefined &&
            order.onlinePaymentSettlement === undefined &&
            order.payments.length === 0;
          const paidPos =
            order.source === 'POS' &&
            ['TAKE_AWAY', 'DINE_IN'].includes(order.fulfillment.behavior) &&
            order.onlinePaymentIntent === undefined &&
            order.onlinePaymentSettlement === undefined &&
            order.payments.length > 0 &&
            order.payments.reduce((sum, p) => sum + p.allocatedMinor, 0) === order.totalMinor;
          if (
            order.status !== 'ACTIVE' ||
            (!online && !paidPos) ||
            (candidate.source === 'LOCAL' && !paidPos)
          )
            throw new DomainInvariantError(
              'Only a paid POS order or an unpaid ready pickup supports this command.',
            );
          // Use original canonical intent; changing payment methods/amounts is a
          // distinct future audited command, never an arbitrary device payload.
          updated = await this.#markDoneInTransaction(
            transaction,
            context,
            this.#runtime.now(),
            orderId,
          );
        } else
          updated = await this.#readyForPickupInTransaction(
            transaction,
            context,
            this.#runtime.now(),
            orderId,
          );
        return { orderId: updated.id, revision: orderLifecycle(updated).revision };
      });
    });
  }

  async #readyForPickupInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    orderId: OrderId,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, orderId);
    const updated = markOnlinePickupReady(order, now);
    const transition = this.#transition(
      'ORDER_READY_FOR_PICKUP',
      order,
      updated,
      context.operator,
      now,
    );
    await transaction.orders.updateOperationalState(updated);
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'ORDER_READY_FOR_PICKUP', {
        fromStatus: 'ACTIVE',
        toStatus: 'ACTIVE',
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'ORDER_READY_FOR_PICKUP', transition, [], null),
    );
    return updated;
  }

  async markDone(orderId: OrderId, finalPayment?: PaymentDraft): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#markDoneInTransaction(transaction, context, now, orderId, finalPayment),
    );
  }

  async #markDoneInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    orderId: OrderId,
    finalPayment?: PaymentDraft,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, orderId);
    const firstOnlineSettlement =
      order.onlinePaymentIntent !== undefined && order.onlinePaymentSettlement === undefined;
    if (finalPayment !== undefined && !firstOnlineSettlement)
      throw new DomainInvariantError('Settled or legacy order payment cannot be rewritten.');
    let updated = markOrderDone(order, now);
    if (firstOnlineSettlement) {
      const config = await transaction.configuration.getForShop(context.shopId);
      if (config === null) throw new DomainInvariantError('Payment configuration unavailable.');
      const methods = config.paymentMethods.filter(isOnlineCashOrInstaPay);
      const paymentContext = {
        channel: 'ONLINE' as const,
        deliveryZoneId:
          order.fulfillment.behavior === 'DELIVERY' ? order.fulfillment.delivery!.zoneId : null,
        paymentMethodZoneRules: config.settings?.paymentMethodZoneRules,
      };
      const chosen =
        finalPayment ??
        defaultOnlinePaymentSettlement(
          order.onlinePaymentIntent!,
          methods,
          order.totalMinor,
          paymentContext,
        );
      const prepared = preparePaymentParts(chosen, methods, order.totalMinor, paymentContext);
      if (
        prepared.some((part) => part.allocatedMinor <= 0) ||
        new Set(prepared.map((part) => part.method.logicType)).size !== prepared.length
      )
        throw new DomainInvariantError(
          'Online split requires positive Cash and InstaPay allocations.',
        );
      const payments: PaymentPart[] = prepared.map((part) => {
        const base = {
          id: this.#id<PaymentId>(),
          allocatedMinor: part.allocatedMinor,
          reference: part.reference,
          manuallyConfirmed: part.manualConfirmed,
        };
        return part.method.logicType === 'CASH'
          ? {
              ...base,
              method: { ...part.method, logicType: 'CASH' },
              receivedMinor: part.receivedMinor!,
              changeMinor: part.changeMinor!,
            }
          : {
              ...base,
              method: { ...part.method, logicType: part.method.logicType },
              receivedMinor: null,
              changeMinor: null,
            };
      });
      updated = {
        ...updated,
        payments,
        onlinePaymentSettlement: { settledAt: now, workerId: context.operator.id },
      };
      assertOrderSnapshotIntegrity(updated);
    }
    const existingMovements = await transaction.inventory.listMovementsForOrder(order.id);
    const reservationByItem = activeReservationByItem(existingMovements);
    const inventoryMovements: InventoryMovement[] = [];
    for (const [itemId, reservedMicros] of reservationByItem) {
      if (reservedMicros <= 0) continue;
      const unitCostMinor = await transaction.inventory.getWeightedUnitCost(itemId);
      const movement: InventoryMovement = {
        id: this.#id<InventoryMovementId>(),
        shopId: order.shopId,
        businessDayId: order.businessDayId,
        itemId,
        movementType: 'ORDER_CONSUMPTION',
        quantityDeltaMicros: stockQuantityMicros(-reservedMicros),
        reservedDeltaMicros: stockQuantityMicros(-reservedMicros),
        idempotencyKey: reviewKey(
          order,
          `order-consumption:${order.id}:${orderLifecycle(order).revision + 1}:${itemId}`,
        ),
        workerId: context.operator.id,
        ...(unitCostMinor === undefined ? {} : { unitCostMinor }),
        orderId: order.id,
        createdAt: now,
        compensatesMovementId: null,
      };
      inventoryMovements.push(movement);
      await transaction.inventory.appendMovement(movement);
    }

    const transition = this.#transition('ORDER_MARKED_DONE', order, updated, context.operator, now);
    await transaction.orders.updateOperationalState(
      updated,
      firstOnlineSettlement ? { settleOnlinePayment: true } : undefined,
    );
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'ORDER_MARKED_DONE', {
        fromStatus: 'ACTIVE',
        toStatus: 'DONE',
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'ORDER_MARKED_DONE', transition, inventoryMovements, null),
    );
    return updated;
  }

  async undoDone(orderId: OrderId): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#undoDoneInTransaction(transaction, context, now, orderId),
    );
  }

  async #undoDoneInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    orderId: OrderId,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, orderId);
    if (!canUndoOrderDone(order, now)) {
      throw new DomainInvariantError('The Done undo window has expired.');
    }

    const existingMovements = await transaction.inventory.listMovementsForOrder(order.id);
    const ownerCompensatedIds = ownerReviewCompensatedMovementIds(existingMovements);
    const reversedConsumptionIds = new Set(ownerCompensatedIds);
    for (const reversedId of new Set(
      existingMovements
        .filter(
          (movement) =>
            movement.movementType === 'ORDER_CONSUMPTION_REVERSAL' &&
            !ownerCompensatedIds.has(movement.id),
        )
        .map((movement) => movement.compensatesMovementId)
        .filter((movementId): movementId is InventoryMovementId => movementId !== null),
    ))
      reversedConsumptionIds.add(reversedId);
    const inventoryMovements: InventoryMovement[] = [];
    for (const movement of existingMovements) {
      if (
        movement.movementType !== 'ORDER_CONSUMPTION' ||
        (movement.reservedDeltaMicros ?? 0) >= 0 ||
        reversedConsumptionIds.has(movement.id)
      ) {
        continue;
      }
      const reversedQuantity = -movement.quantityDeltaMicros;
      const restoredReservation = -(movement.reservedDeltaMicros ?? 0);
      const reversal: InventoryMovement = {
        id: this.#id<InventoryMovementId>(),
        shopId: order.shopId,
        businessDayId: order.businessDayId,
        itemId: movement.itemId,
        movementType: 'ORDER_CONSUMPTION_REVERSAL',
        quantityDeltaMicros: stockQuantityMicros(reversedQuantity),
        reservedDeltaMicros: stockQuantityMicros(restoredReservation),
        idempotencyKey: reviewKey(order, `order-consumption-reversal:${order.id}:${movement.id}`),
        workerId: context.operator.id,
        ...(movement.unitCostMinor === undefined ? {} : { unitCostMinor: movement.unitCostMinor }),
        orderId: order.id,
        createdAt: now,
        compensatesMovementId: movement.id,
      };
      inventoryMovements.push(reversal);
      await transaction.inventory.appendMovement(reversal);
    }

    const updated = undoOrderDone(order);
    const transition = this.#transition('ORDER_DONE_UNDONE', order, updated, context.operator, now);
    await transaction.orders.updateOperationalState(updated);
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'ORDER_DONE_UNDONE', {
        fromStatus: 'DONE',
        toStatus: 'ACTIVE',
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'ORDER_DONE_UNDONE', transition, inventoryMovements, null),
    );
    return updated;
  }

  async cancelOrder(input: CancelOrderInput): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#cancelOrderInTransaction(transaction, context, now, input),
    );
  }

  async #cancelOrderInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    input: CancelOrderInput,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, input.orderId);
    const configuration = await transaction.configuration.getForShop(context.shopId);
    const reasonCodes = configuration?.reasonCodes ?? [];
    const configuredCancellationReasons = reasonCodes.filter(
      (candidate) => candidate.active && candidate.family === 'CANCELLATION',
    );
    const configuredReasonAuthority = configuredCancellationReasons.length > 0;

    if (configuredReasonAuthority && input.reasonCodeId === undefined) {
      throw new DomainInvariantError(
        'A published cancellation reason is required for this configuration.',
      );
    }

    let reasonCode: OrderReasonCodeSnapshot | undefined;
    if (input.reasonCodeId !== undefined) {
      const configured = configuredCancellationReasons.find(
        (candidate) => candidate.id === input.reasonCodeId,
      );
      if (configured === undefined) {
        throw new DomainInvariantError(
          'The selected cancellation reason is not active in the published configuration.',
        );
      }
      reasonCode = {
        id: configured.id,
        key: configured.key,
        family: configured.family,
        label: configured.label,
        version: configured.version,
        scope: configured.scope,
      };
    }

    const updated = cancelActiveOrder(order, {
      at: now,
      workerId: context.operator.id,
      workerName: context.operator.displayName,
      foodPrepared: input.foodPrepared,
      reason: reasonCode?.label ?? input.reason,
      ...(reasonCode !== undefined ? { reasonCode } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
    const existingMovements = await transaction.inventory.listMovementsForOrder(order.id);
    const reservationByItem = activeReservationByItem(existingMovements);
    const inventoryMovements: InventoryMovement[] = [];
    const activeReservations = [...reservationByItem.entries()].filter(
      ([, reservedMicros]) => reservedMicros > 0,
    );

    if (activeReservations.length > 0) {
      for (const [itemId, reservedMicros] of activeReservations) {
        const unitCostMinor = input.foodPrepared
          ? await transaction.inventory.getWeightedUnitCost(itemId)
          : undefined;
        const movement: InventoryMovement = input.foodPrepared
          ? {
              id: this.#id<InventoryMovementId>(),
              shopId: order.shopId,
              businessDayId: order.businessDayId,
              itemId,
              movementType: 'ORDER_CONSUMPTION',
              quantityDeltaMicros: stockQuantityMicros(-reservedMicros),
              reservedDeltaMicros: stockQuantityMicros(-reservedMicros),
              idempotencyKey: reviewKey(order, `cancel-prepared-consumption:${order.id}:${itemId}`),
              workerId: context.operator.id,
              ...(unitCostMinor === undefined ? {} : { unitCostMinor }),
              orderId: order.id,
              createdAt: now,
              compensatesMovementId: null,
            }
          : {
              id: this.#id<InventoryMovementId>(),
              shopId: order.shopId,
              businessDayId: order.businessDayId,
              itemId,
              movementType: 'ORDER_RESERVATION_RELEASE',
              quantityDeltaMicros: stockQuantityMicros(0),
              reservedDeltaMicros: stockQuantityMicros(-reservedMicros),
              idempotencyKey: reviewKey(order, `order-reservation-release:${order.id}:${itemId}`),
              workerId: context.operator.id,
              orderId: order.id,
              createdAt: now,
              compensatesMovementId: null,
            };
        inventoryMovements.push(movement);
        await transaction.inventory.appendMovement(movement);
      }
    } else if (!input.foodPrepared) {
      // Compatibility for ACTIVE orders created before reservation-at-placement was introduced.
      const compensated = ownerReviewCompensatedMovementIds(existingMovements);
      for (const movement of existingMovements) {
        if (
          movement.movementType !== 'ORDER_CONSUMPTION' ||
          (movement.reservedDeltaMicros ?? 0) !== 0 ||
          compensated.has(movement.id)
        ) {
          continue;
        }
        if (movement.quantityDeltaMicros >= 0) {
          throw new DomainInvariantError('Order consumption movement must be negative.');
        }
        const restock: InventoryMovement = {
          id: this.#id<InventoryMovementId>(),
          shopId: order.shopId,
          businessDayId: order.businessDayId,
          itemId: movement.itemId,
          movementType: 'CANCEL_RESTOCK',
          quantityDeltaMicros: stockQuantityMicros(-movement.quantityDeltaMicros),
          reservedDeltaMicros: stockQuantityMicros(0),
          idempotencyKey: reviewKey(order, `cancel-restock:${order.id}:${movement.id}`),
          workerId: context.operator.id,
          orderId: order.id,
          createdAt: now,
          compensatesMovementId: movement.id,
        };
        inventoryMovements.push(restock);
        await transaction.inventory.appendMovement(restock);
      }
    }

    await transaction.orders.updateOperationalState(updated);
    const cancellation = orderLifecycle(updated).cancellation;
    if (cancellation === null) throw new Error('Cancelled order is missing cancellation metadata.');
    const transition = this.#transition('ORDER_CANCELLED', order, updated, context.operator, now, {
      reason: cancellation.reason,
      foodPrepared: cancellation.foodPrepared,
      stockRestored: cancellation.stockRestored,
    });
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'ORDER_CANCELLED', {
        reason: cancellation.reason,
        foodPrepared: cancellation.foodPrepared,
        stockRestored: cancellation.stockRestored,
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'ORDER_CANCELLED', transition, inventoryMovements, null),
    );
    return updated;
  }

  async returnDelivery(input: ReturnDeliveryInput): Promise<OrderTransitionResult> {
    return this.#mutate((transaction, context, now) =>
      this.#returnDeliveryInTransaction(transaction, context, now, input),
    );
  }

  async #returnDeliveryInTransaction(
    transaction: OperationsTransaction,
    context: MutationContext,
    now: Instant,
    input: ReturnDeliveryInput,
  ): Promise<OrderSnapshot> {
    const order = await this.#currentOrder(transaction, context, input.orderId);
    const configuration = await transaction.configuration.getForShop(context.shopId);
    const reasonCodes = configuration?.reasonCodes ?? [];
    const configuredReturnReasons = reasonCodes.filter(
      (candidate) => candidate.active && candidate.family === 'REFUND_RETURN',
    );
    const configuredReasonAuthority = configuredReturnReasons.length > 0;

    if (configuredReasonAuthority && input.reasonCodeId === undefined) {
      throw new DomainInvariantError(
        'A published refund/return reason is required for this configuration.',
      );
    }

    let reasonCode: OrderReasonCodeSnapshot | undefined;
    if (input.reasonCodeId !== undefined) {
      const configured = configuredReturnReasons.find(
        (candidate) => candidate.id === input.reasonCodeId,
      );
      if (configured === undefined) {
        throw new DomainInvariantError(
          'The selected refund/return reason is not active in the published configuration.',
        );
      }
      reasonCode = {
        id: configured.id,
        key: configured.key,
        family: configured.family,
        label: configured.label,
        version: configured.version,
        scope: configured.scope,
      };
    }

    const updated = returnFailedDelivery(order, {
      at: now,
      workerId: context.operator.id,
      workerName: context.operator.displayName,
      reason: reasonCode?.label ?? input.reason,
      ...(reasonCode !== undefined ? { reasonCode } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
    const inventoryMovements: InventoryMovement[] = [];
    if (order.status === 'ACTIVE') {
      const reservations = activeReservationByItem(
        await transaction.inventory.listMovementsForOrder(order.id),
      );
      for (const [itemId, reservedMicros] of reservations) {
        if (reservedMicros <= 0) continue;
        const unitCostMinor = await transaction.inventory.getWeightedUnitCost(itemId);
        const movement: InventoryMovement = {
          id: this.#id<InventoryMovementId>(),
          shopId: order.shopId,
          businessDayId: order.businessDayId,
          itemId,
          movementType: 'ORDER_CONSUMPTION',
          quantityDeltaMicros: stockQuantityMicros(-reservedMicros),
          reservedDeltaMicros: stockQuantityMicros(-reservedMicros),
          idempotencyKey: reviewKey(
            order,
            `delivery-failed-consumption:${order.id}:${orderLifecycle(updated).revision}:${itemId}`,
          ),
          workerId: context.operator.id,
          ...(unitCostMinor === undefined ? {} : { unitCostMinor }),
          orderId: order.id,
          createdAt: now,
          compensatesMovementId: null,
        };
        inventoryMovements.push(movement);
        await transaction.inventory.appendMovement(movement);
      }
    }
    const returned = orderLifecycle(updated).returned;
    if (returned === null) throw new Error('Returned Delivery is missing return metadata.');

    const expense: Extract<Expense, { kind: 'DELIVERY_FAILED' }> = {
      id: this.#id<ExpenseId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      kind: 'DELIVERY_FAILED',
      description: `Delivery Failed — Order #${order.displayOrderNo}: ${itemSummary(order)}`,
      amountMinor: null,
      paidFrom: null,
      note: returned.reason,
      orderId: order.id,
      createdByWorkerId: context.operator.id,
      createdAt: now,
    };

    await transaction.orders.updateOperationalState(updated);
    await transaction.expenses.put(expense);
    const transition = this.#transition(
      'DELIVERY_RETURNED',
      order,
      updated,
      context.operator,
      now,
      { reason: returned.reason },
    );
    await transaction.audit.append(
      this.#audit(updated, context.operator, now, 'DELIVERY_RETURNED', {
        reason: returned.reason,
        ...(returned.reasonCode === undefined
          ? {}
          : {
              reasonCodeId: returned.reasonCode.id,
              reasonCodeKey: returned.reasonCode.key,
              reasonCodeVersion: returned.reasonCode.version,
            }),
        historicalOrderTotalMinor: order.totalMinor,
        recognizedRevenueMinor: ZERO_MONEY,
        collectedPaymentMinor: ZERO_MONEY,
        excludedFromExpectedReconciliation: true,
        inventoryRestored: false,
        expenseId: expense.id,
        operationalRevision: transition.revision,
      }),
    );
    await transaction.outbox.append(
      this.#outbox(updated, now, 'DELIVERY_RETURNED', transition, inventoryMovements, expense),
    );
    return updated;
  }

  async #mutate(
    work: (
      transaction: OperationsTransaction,
      context: MutationContext,
      now: Instant,
    ) => Promise<OrderSnapshot>,
  ): Promise<OrderTransitionResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const contextResult = await this.#resolveMutationContext();
        if (!contextResult.ok) return contextResult;
        const context = contextResult.value;
        const now = this.#runtime.now();
        const updated = await this.#database.transaction((transaction) =>
          work(transaction, context, now),
        );
        return ok(updated);
      } catch (cause) {
        return err(transitionError(cause));
      }
    });
  }

  async #resolveMutationContext(): Promise<Result<MutationContext, ApplicationError>> {
    const shops = await this.#readModel.listActiveShops();
    const shop = shops.length === 1 ? shops[0] : undefined;
    if (shop === undefined) {
      return err({
        code: 'CONFLICT_ERROR',
        message: 'This device is not assigned to exactly one active shop.',
      });
    }
    const day = await this.#database.transaction((transaction) =>
      transaction.businessDays.getOpenForShop(shop.id),
    );
    if (day === null || day.status !== 'OPEN') {
      return err({ code: 'CONFLICT_ERROR', message: 'No active Business Day.' });
    }
    if (
      (
        await this.#database.transaction(
          (tx) => tx.businessDays.getCanonicalVerification?.(day.id) ?? Promise.resolve(null),
        )
      )?.match(/^(CONFLICT|RECOVERY_ONLY)/)
    )
      return err({
        code: 'CONFLICT_ERROR',
        message:
          'Business Day recovery required; reconcile and close the recovered day before new activity. Local events have been preserved.',
      });
    const session = await this.#readModel.getOpenWorkerSession(day.id);
    if (session === null || session.endedAt !== null) {
      return err({ code: 'CONFLICT_ERROR', message: 'A Current Operator is required.' });
    }
    const worker = await this.#database.transaction((transaction) =>
      transaction.workers.getById(session.workerId),
    );
    if (worker === null || !worker.active || worker.shopId !== shop.id) {
      return err({ code: 'CONFLICT_ERROR', message: 'The Current Operator is unavailable.' });
    }
    return ok({ shopId: shop.id, businessDayId: day.id, operator: worker });
  }

  async #currentOrder(
    transaction: OperationsTransaction,
    context: MutationContext,
    orderId: OrderId,
  ): Promise<OrderSnapshot> {
    const day = await transaction.businessDays.getOpenForShop(context.shopId);
    if (day === null || day.status !== 'OPEN' || day.id !== context.businessDayId) {
      throw new DomainInvariantError('The Business Day changed before the order action committed.');
    }
    const order = await transaction.orders.getById(orderId);
    if (order === null || order.shopId !== context.shopId || order.businessDayId !== day.id) {
      throw new DomainInvariantError('The order is not part of the current Business Day.');
    }
    if (await transaction.outbox.hasUnresolvedOwnerReview?.(context.shopId, orderId)) {
      throw new DomainInvariantError(
        'This order needs Owner reconciliation before recording another action.',
      );
    }
    return order;
  }

  #transition(
    eventType: OrderTransitionSyncSnapshotV1['eventType'],
    from: OrderSnapshot,
    to: OrderSnapshot,
    worker: Worker,
    at: Instant,
    detail: {
      readonly reason?: string;
      readonly foodPrepared?: boolean;
      readonly stockRestored?: boolean;
    } = {},
  ): OrderTransitionSyncSnapshotV1 {
    return {
      eventType,
      revision: orderLifecycle(to).revision,
      fromStatus: from.status,
      toStatus: to.status,
      at,
      workerId: worker.id,
      workerName: worker.displayName,
      reason: detail.reason ?? null,
      foodPrepared: detail.foodPrepared ?? null,
      stockRestored: detail.stockRestored ?? null,
    };
  }

  #audit(
    order: OrderSnapshot,
    worker: Worker,
    createdAt: Instant,
    eventType: Extract<
      AuditEvent['eventType'],
      | 'ORDER_READY_FOR_PICKUP'
      | 'ORDER_DISPATCHED'
      | 'ORDER_MARKED_DONE'
      | 'ORDER_DONE_UNDONE'
      | 'ORDER_CANCELLED'
      | 'DELIVERY_RETURNED'
    >,
    details: Readonly<Record<string, JsonValue>>,
  ): AuditEvent {
    return {
      id: this.#id<AuditEventId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      eventType,
      workerId: worker.id,
      createdAt,
      details,
    };
  }

  #outbox(
    order: OrderSnapshot,
    createdAt: Instant,
    eventType:
      | 'ORDER_READY_FOR_PICKUP'
      | 'ORDER_DISPATCHED'
      | 'ORDER_MARKED_DONE'
      | 'ORDER_DONE_UNDONE'
      | 'ORDER_CANCELLED'
      | 'DELIVERY_RETURNED',
    transition: OrderTransitionSyncSnapshotV1,
    inventoryMovements: readonly InventoryMovement[],
    deliveryFailedExpense: Extract<Expense, { kind: 'DELIVERY_FAILED' }> | null,
  ): OutboxEvent {
    const payload = {
      eventType,
      version: 1,
      order,
      transition,
      inventoryMovements,
      deliveryFailedExpense,
    } satisfies OperationsSyncPayloadV1;
    const revision = orderLifecycle(order).revision;
    return {
      id: this.#id<OutboxEventId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      aggregateRevision: revision,
      eventType,
      idempotencyKey: reviewKey(order, `order-operational:${order.id}:${revision}:${eventType}`),
      payloadVersion: 1,
      payload: operationsSyncPayloadJson(payload),
      createdAt,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      deliveredAt: null,
    };
  }

  #id<Id extends EntityId>(): Id {
    return parseEntityId<Id>(this.#runtime.createUuid());
  }
}
