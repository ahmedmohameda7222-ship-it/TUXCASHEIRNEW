import {
  DomainInvariantError,
  businessDayActivityBlockMessage,
  addMoney,
  allocateDisplayOrderNo,
  hasMeaningfulOrderDraft,
  normalizeEgyptianPhone,
  moneyMinor,
  parseRequestedOnlinePaymentIntent,
  assertOrderSnapshotIntegrity,
  operationsSyncPayloadJson,
  parseEntityId,
  parseOrderDraft,
  preparePaymentParts,
  stockQuantityMicros,
  validateOrderDraft,
  ZERO_MONEY,
  type AuditEvent,
  type AuditEventId,
  type BusinessDayId,
  type DeviceId,
  type JsonValue,
  type CustomerContact,
  type CustomerContactId,
  type DeliveryZoneId,
  type EntityId,
  type Instant,
  type InventoryItemId,
  type InventoryMovement,
  type InventoryMovementId,
  type OpenBusinessDay,
  type OperationsConfigurationSnapshot,
  type OperationsSyncPayloadV1,
  type OrderDraft,
  type OrderFulfillmentSnapshot,
  type OrderId,
  type OrderItemId,
  type OrderSnapshot,
  type RequestedOnlinePaymentIntent,
  type OrderValidationIssue,
  type ParkedOrderDraft,
  type OutboxEvent,
  type OutboxEventId,
  type PaymentId,
  type PaymentPart,
  type ShopId,
  type Worker,
  type WorkerId,
} from '@tux/domain';
import type {
  OperationsDatabase,
  OperationsTransaction,
  OperatorSessionReadModel,
  OrderDraftStore,
} from '@tux/persistence';
import { parseCachedOnlineOrderRequest } from '@tux/persistence';
import { prepareOnlineOrderAcceptanceDraft } from './onlineOrderAcceptance';
import {
  assertManagedWriterIdentity,
  parseManagedOnlineAcceptanceInput,
  type ManagedOnlineAcceptanceCommand,
} from './managedDeliveryCommands';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import type { ApplicationError } from './errors';
import { unavailableOrderPrinter, type OrderPrinter } from './orderPrinter';
import {
  unavailableOrderRewardAuthority,
  type OrderRewardAuthority,
  type OrderRewardReservation,
} from './orderRewards';
import { err, ok, type Result } from './result';

export interface OrdersRuntime {
  now(): Instant;
  createUuid(): string;
}

export interface OrdersCustomerPrefill {
  readonly normalizedPhone: string;
  readonly displayPhone: string;
  readonly customerName: string;
  readonly address: string | null;
  readonly zoneId: DeliveryZoneId | null;
}

export interface ParkedOrderSummary {
  readonly id: string;
  readonly parkedAt: Instant;
  readonly parkedByWorkerId: WorkerId;
  readonly lineCount: number;
  readonly customerName: string;
  readonly displayPhone: string;
  readonly totalQuantity: number;
}

export interface OrdersWorkspace {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly configuration: OperationsConfigurationSnapshot;
  readonly operator: {
    readonly id: Worker['id'];
    readonly displayName: string;
  };
  readonly draft: OrderDraft;
  readonly recoveryState: 'NONE' | 'PREVIOUS_ORDER_ALREADY_SAVED';
  readonly parkedDrafts: readonly ParkedOrderSummary[];
}

export interface OrderPlacement {
  readonly order: OrderSnapshot;
  readonly replayed: boolean;
  readonly nextDraft: OrderDraft;
  readonly postCommitWarnings: readonly string[];
}

export interface OrderPlacementError extends ApplicationError {
  readonly validationIssues?: readonly OrderValidationIssue[];
  readonly currentConfigurationVersion?: number;
}

export type OrdersWorkspaceResult = Result<OrdersWorkspace, ApplicationError>;
export type OrderPlacementResult = Result<OrderPlacement, OrderPlacementError>;

interface ResolvedContext {
  readonly shopId: ShopId;
  readonly day: OpenBusinessDay;
  readonly configuration: OperationsConfigurationSnapshot;
  readonly operator: Worker;
}

type PlacementAuthority =
  | { readonly source: 'POS'; readonly expectedConfigurationVersion?: number }
  | {
      readonly source: 'ONLINE';
      readonly orderId: OrderId;
      readonly onlineOrderNumber?: string;
      readonly onlinePaymentIntent?: RequestedOnlinePaymentIntent;
      readonly onlineCustomer?: NonNullable<OrderSnapshot['onlineCustomer']>;
    };

export type ManagedPosRejectionReason =
  | 'VALIDATION_FAILED'
  | 'STALE_CONFIGURATION'
  | 'STOCK_UNAVAILABLE'
  | 'BUSINESS_DAY_RECOVERY_REQUIRED'
  | 'WORKER_NOT_AUTHORIZED';
/** Only raised from explicit pre-write validations inside the rollback-guaranteed command transaction. */
export class VerifiedPrimaryPosRejectedError extends Error {
  constructor(
    readonly reason: ManagedPosRejectionReason,
    message: string,
  ) {
    super(message);
    this.name = 'VerifiedPrimaryPosRejectedError';
  }
}
export interface VerifiedPrimaryPosPlacement {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly commandId: string;
  readonly kind: 'PLACE_ORDER';
  readonly source: 'LOCAL' | 'SECONDARY';
  readonly requesterDeviceId: DeviceId;
  readonly workerId: WorkerId;
  readonly input: JsonValue;
  readonly serverInputDigest: string | null;
  readonly expectedOrderRevision: null;
  readonly expectedConfigurationVersion: number;
}
export interface VerifiedPrimaryPosOutcome {
  readonly status: 'COMMITTED_LOCALLY' | 'REPLAYED_LOCALLY';
  readonly outcome: JsonValue;
  readonly receipts: readonly { eventId: string; writerSequence: number; payloadDigest: string }[];
}
interface PrimaryPosExecutor {
  executePrimaryCommand(
    command: VerifiedPrimaryPosPlacement | ManagedOnlineAcceptanceCommand,
    work: (transaction: OperationsTransaction) => Promise<JsonValue>,
  ): Promise<VerifiedPrimaryPosOutcome>;
}
interface CommittedOrderPlacement {
  readonly order: OrderSnapshot;
  readonly replayed: boolean;
  readonly configuration: OperationsConfigurationSnapshot;
}

interface DraftResetResult {
  readonly nextDraft: OrderDraft;
  readonly warnings: readonly string[];
}

function persistenceError(message: string, cause: unknown): ApplicationError {
  return { code: 'LOCAL_PERSISTENCE_ERROR', message, cause };
}

function firstActiveOrderTypeId(
  configuration: OperationsConfigurationSnapshot,
): OrderDraft['orderTypeId'] {
  const ordered = configuration.orderTypes
    .filter((orderType) => orderType.active)
    .sort((left, right) => left.sortOrder - right.sortOrder);
  return ordered[0]?.id ?? null;
}

function receiptIdentityForOrder(
  configuration: OperationsConfigurationSnapshot,
  displayOrderNo: number,
  visibleLabel?: string,
): Pick<OrderSnapshot, 'displayOrderLabel' | 'receiptSnapshot'> {
  const settings = configuration.settings;
  if (settings === undefined || settings === null)
    return visibleLabel === undefined ? {} : { displayOrderLabel: visibleLabel };

  const configuredPrefix = settings.values['receipt.orderPrefix'];
  const configuredFooter = settings.values['receipt.footer'];
  const orderNumberPrefix = typeof configuredPrefix === 'string' ? configuredPrefix : '#';

  return {
    displayOrderLabel: visibleLabel ?? `${orderNumberPrefix}${displayOrderNo}`,
    receiptSnapshot: {
      configurationVersion: configuration.version,
      shopDisplayName: settings.shopIdentity.displayName,
      address: settings.shopIdentity.address,
      contactPhone: settings.shopIdentity.phone,
      footer: typeof configuredFooter === 'string' ? configuredFooter : null,
      orderNumberPrefix,
    },
  };
}

export function createEmptyOrderDraft(input: {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly draftScopeId: string;
  readonly configuration: OperationsConfigurationSnapshot;
  readonly now: Instant;
  readonly checkoutIntentKey: string;
}): OrderDraft {
  return {
    shopId: input.shopId,
    businessDayId: input.businessDayId,
    draftScopeId: input.draftScopeId,
    revision: 0,
    updatedAt: input.now,
    checkoutIntentKey: input.checkoutIntentKey,
    orderTypeId: firstActiveOrderTypeId(input.configuration),
    lines: [],
    orderNote: null,
    discountMinor: ZERO_MONEY,
    reward: null,
    delivery: {
      displayPhone: '',
      normalizedPhone: '',
      customerName: '',
      address: '',
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: ZERO_MONEY,
      finalFeeMinor: ZERO_MONEY,
    },
    payment: { mode: 'NONE' },
  };
}

function parkedOrderSummary(value: ParkedOrderDraft): ParkedOrderSummary {
  const totalQuantity = value.draft.lines.reduce((total, line) => total + line.quantity, 0);
  if (!Number.isSafeInteger(totalQuantity)) {
    throw new RangeError('Parked order draft quantity exceeded the safe integer range.');
  }
  return {
    id: value.id,
    parkedAt: value.parkedAt,
    parkedByWorkerId: value.parkedByWorkerId,
    lineCount: value.draft.lines.length,
    customerName: value.draft.delivery.customerName,
    displayPhone: value.draft.delivery.displayPhone,
    totalQuantity,
  };
}

function parkedOrderDraft(input: {
  readonly id: string;
  readonly draft: OrderDraft;
  readonly parkedAt: Instant;
  readonly parkedByWorkerId: WorkerId;
}): ParkedOrderDraft {
  return {
    id: input.id,
    shopId: input.draft.shopId,
    businessDayId: input.draft.businessDayId,
    draftScopeId: input.draft.draftScopeId,
    draft: input.draft,
    parkedAt: input.parkedAt,
    parkedByWorkerId: input.parkedByWorkerId,
    state: 'PARKED',
    resolvedAt: null,
    resolvedByWorkerId: null,
  };
}

function orderDraftKey(draft: Pick<OrderDraft, 'shopId' | 'businessDayId' | 'draftScopeId'>) {
  return {
    shopId: draft.shopId,
    businessDayId: draft.businessDayId,
    draftScopeId: draft.draftScopeId,
  };
}

function addConsumption(
  usage: Map<InventoryItemId, number>,
  itemId: InventoryItemId,
  quantityMicros: number,
): void {
  const next = (usage.get(itemId) ?? 0) + quantityMicros;
  if (!Number.isSafeInteger(next)) {
    throw new RangeError('Inventory recipe consumption exceeded the safe integer range.');
  }
  usage.set(itemId, next);
}

function calculateInventoryConsumption(
  draft: OrderDraft,
  configuration: OperationsConfigurationSnapshot,
): ReadonlyMap<InventoryItemId, number> {
  const usage = new Map<InventoryItemId, number>();

  const addProductRecipe = (productId: string, multiplier: number): void => {
    if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
      throw new RangeError('Inventory recipe multiplier must be a positive safe integer.');
    }
    for (const recipe of configuration.recipeLines) {
      if (recipe.productId !== productId) continue;
      const quantity = recipe.quantityMicros * multiplier;
      if (!Number.isSafeInteger(quantity)) {
        throw new RangeError('Inventory recipe consumption exceeded the safe integer range.');
      }
      addConsumption(usage, recipe.inventoryItemId, quantity);
    }
  };

  for (const line of draft.lines) {
    addProductRecipe(line.productId, line.quantity);
    for (const beverage of line.comboBeverages) addProductRecipe(beverage.productId, 1);
    for (const modifierSnapshot of line.modifiers) {
      const modifier = configuration.modifiers.find(
        (candidate) => candidate.id === modifierSnapshot.modifierId,
      );
      if (modifier?.standaloneProductId !== null && modifier?.standaloneProductId !== undefined) {
        addProductRecipe(modifier.standaloneProductId, modifierSnapshot.quantity * line.quantity);
      }
    }
  }
  return usage;
}

export class OperationsOrdersService {
  readonly #database: OperationsDatabase;
  readonly #readModel: OperatorSessionReadModel;
  readonly #draftStore: OrderDraftStore;
  readonly #runtime: OrdersRuntime;
  readonly #coordinator: ApplicationCommandCoordinator;
  readonly #printer: OrderPrinter;
  readonly #rewardAuthority: OrderRewardAuthority;

  constructor(
    database: OperationsDatabase,
    readModel: OperatorSessionReadModel,
    draftStore: OrderDraftStore,
    runtime: OrdersRuntime,
    coordinator = new ApplicationCommandCoordinator(),
    printer: OrderPrinter = unavailableOrderPrinter,
    rewardAuthority: OrderRewardAuthority = unavailableOrderRewardAuthority,
  ) {
    this.#database = database;
    this.#readModel = readModel;
    this.#draftStore = draftStore;
    this.#runtime = runtime;
    this.#coordinator = coordinator;
    this.#printer = printer;
    this.#rewardAuthority = rewardAuthority;
  }

  async loadWorkspace(draftScopeId: string): Promise<OrdersWorkspaceResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        if (draftScopeId.trim().length === 0) {
          return err({ code: 'VALIDATION_ERROR', message: 'Draft scope is required.' });
        }
        const context = await this.#resolveContext();
        if (!context.ok) return context;
        const { shopId, day, configuration, operator } = context.value;
        const key = { shopId, businessDayId: day.id, draftScopeId };
        let draft = await this.#draftStore.get(key);
        let recoveryState: OrdersWorkspace['recoveryState'] = 'NONE';
        if (draft === null) {
          draft = createEmptyOrderDraft({
            shopId,
            businessDayId: day.id,
            draftScopeId,
            configuration,
            now: this.#runtime.now(),
            checkoutIntentKey: this.#runtime.createUuid(),
          });
          await this.#draftStore.put(draft);
        } else {
          const loadedDraft = draft;
          const committedOrder = await this.#database.transaction((transaction) =>
            transaction.orders.getByIdempotencyKey(shopId, loadedDraft.checkoutIntentKey),
          );
          if (committedOrder !== null) {
            draft = await this.#recoverCommittedDraftOnLoad(loadedDraft, configuration);
            recoveryState = 'PREVIOUS_ORDER_ALREADY_SAVED';
          }
        }
        return this.#workspaceResult({
          shopId,
          day,
          configuration,
          operator,
          draft,
          recoveryState,
        });
      } catch (cause) {
        return err(persistenceError('Could not load the local Orders workspace.', cause));
      }
    });
  }

  async startOrderFromCustomerPrefill(input: {
    readonly draftScopeId: string;
    readonly prefill: OrdersCustomerPrefill;
    readonly parkCurrent: boolean;
  }): Promise<OrdersWorkspaceResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        if (input.draftScopeId.trim().length === 0) {
          return err({ code: 'VALIDATION_ERROR', message: 'Draft scope is required.' });
        }
        const canonicalPhone = input.prefill.normalizedPhone.trim();
        const normalized = normalizeEgyptianPhone(canonicalPhone || input.prefill.displayPhone);
        if (!normalized.valid) {
          return err({
            code: 'VALIDATION_ERROR',
            message: 'A valid Egyptian mobile number is required.',
          });
        }
        const context = await this.#resolveContext();
        if (!context.ok) return context;
        const { shopId, day, configuration, operator } = context.value;
        const key = { shopId, businessDayId: day.id, draftScopeId: input.draftScopeId };
        const current = await this.#draftStore.get(key);
        const meaningful = hasMeaningfulOrderDraft(current);
        if (meaningful && !input.parkCurrent) {
          return err({
            code: 'CONFLICT_ERROR',
            message: 'The current order contains customer work and must be parked explicitly.',
          });
        }
        const zone =
          input.prefill.zoneId === null
            ? undefined
            : configuration.deliveryZones.find(
                (candidate) => candidate.id === input.prefill.zoneId && candidate.active,
              );
        const now = this.#runtime.now();
        const base = createEmptyOrderDraft({
          shopId,
          businessDayId: day.id,
          draftScopeId: input.draftScopeId,
          configuration,
          now,
          checkoutIntentKey: this.#runtime.createUuid(),
        });
        const replacement: OrderDraft = {
          ...base,
          revision: current?.revision ?? base.revision,
          delivery: {
            ...base.delivery,
            normalizedPhone: canonicalPhone || normalized.displayPhone,
            displayPhone: input.prefill.displayPhone.trim() || normalized.displayPhone,
            customerName: input.prefill.customerName.trim(),
            address: input.prefill.address?.trim() ?? '',
            zoneId: zone?.id ?? null,
            zoneLabel: zone?.name ?? '',
            configuredFeeMinor: zone?.feeMinor ?? ZERO_MONEY,
            finalFeeMinor: zone?.feeMinor ?? ZERO_MONEY,
          },
        };
        if (current !== null && meaningful) {
          await this.#draftStore.parkAndReplace({
            activeKey: key,
            expectedActiveRevision: current.revision,
            parked: parkedOrderDraft({
              id: this.#runtime.createUuid(),
              draft: current,
              parkedAt: now,
              parkedByWorkerId: operator.id,
            }),
            replacement,
          });
        } else {
          await this.#draftStore.put(replacement);
        }
        return this.#workspaceResult({
          shopId,
          day,
          configuration,
          operator,
          draft: replacement,
          recoveryState: 'NONE',
        });
      } catch (cause) {
        return err(persistenceError('Could not start the customer-prefilled order.', cause));
      }
    });
  }

  async restoreParkedDraft(input: {
    readonly draftScopeId: string;
    readonly parkedDraftId: string;
    readonly parkCurrent: boolean;
  }): Promise<OrdersWorkspaceResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        if (input.draftScopeId.trim().length === 0 || input.parkedDraftId.trim().length === 0) {
          return err({
            code: 'VALIDATION_ERROR',
            message: 'Draft scope and parked draft are required.',
          });
        }
        const context = await this.#resolveContext();
        if (!context.ok) return context;
        const { shopId, day, configuration, operator } = context.value;
        const key = { shopId, businessDayId: day.id, draftScopeId: input.draftScopeId };
        const current = await this.#draftStore.get(key);
        if (current === null) {
          return err({
            code: 'CONFLICT_ERROR',
            message: 'The active Orders draft is unavailable.',
          });
        }
        const meaningful = hasMeaningfulOrderDraft(current);
        if (meaningful && !input.parkCurrent) {
          return err({
            code: 'CONFLICT_ERROR',
            message: 'The current order contains customer work and must be parked explicitly.',
          });
        }
        const now = this.#runtime.now();
        const restored = await this.#draftStore.restoreParked({
          activeKey: key,
          expectedActiveRevision: current.revision,
          parkedId: input.parkedDraftId,
          parkActiveAs:
            meaningful && input.parkCurrent
              ? parkedOrderDraft({
                  id: this.#runtime.createUuid(),
                  draft: current,
                  parkedAt: now,
                  parkedByWorkerId: operator.id,
                })
              : null,
          restoredAt: now,
          restoredByWorkerId: operator.id,
        });
        return this.#workspaceResult({
          shopId,
          day,
          configuration,
          operator,
          draft: restored.restoredDraft,
          recoveryState: 'NONE',
        });
      } catch (cause) {
        return err(persistenceError('Could not restore the parked order draft.', cause));
      }
    });
  }

  async discardParkedDraft(input: {
    readonly parkedDraftId: string;
  }): Promise<Result<true, ApplicationError>> {
    return this.#coordinator.runExclusive(async () => {
      try {
        if (input.parkedDraftId.trim().length === 0) {
          return err({ code: 'VALIDATION_ERROR', message: 'Parked draft is required.' });
        }
        const context = await this.#resolveContext();
        if (!context.ok) return context;
        await this.#draftStore.discardParked({
          shopId: context.value.shopId,
          businessDayId: context.value.day.id,
          parkedId: input.parkedDraftId,
          resolvedAt: this.#runtime.now(),
          resolvedByWorkerId: context.value.operator.id,
        });
        return ok(true);
      } catch (cause) {
        return err(persistenceError('Could not discard the parked order draft.', cause));
      }
    });
  }

  async saveDraft(draft: OrderDraft): Promise<Result<OrderDraft, ApplicationError>> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const context = await this.#resolveContext();
        if (!context.ok) return context;
        if (
          draft.shopId !== context.value.shopId ||
          draft.businessDayId !== context.value.day.id ||
          draft.draftScopeId.trim().length === 0
        ) {
          return err({
            code: 'CONFLICT_ERROR',
            message: 'This draft no longer belongs to the active Business Day.',
          });
        }
        const updated: OrderDraft = {
          ...draft,
          revision: draft.revision + 1,
          updatedAt: this.#runtime.now(),
        };
        if (!Number.isSafeInteger(updated.revision)) {
          return err({ code: 'VALIDATION_ERROR', message: 'Draft revision overflowed.' });
        }
        await this.#draftStore.put(updated);
        return ok(updated);
      } catch (cause) {
        return err(persistenceError('Could not save the local order draft.', cause));
      }
    });
  }

  async findCustomerByPhone(
    shopId: ShopId,
    normalizedPhone: string,
  ): Promise<Result<CustomerContact | null, ApplicationError>> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const contact = await this.#database.transaction((transaction) =>
          transaction.customerContacts.getByNormalizedPhone(shopId, normalizedPhone),
        );
        return ok(contact);
      } catch (cause) {
        return err(persistenceError('Could not read the local customer contact.', cause));
      }
    });
  }

  async placeOrder(
    draft: OrderDraft,
    placement: PlacementAuthority = {
      source: 'POS',
    },
  ): Promise<OrderPlacementResult> {
    const committed = await this.#coordinator.runExclusive(
      async (): Promise<Result<CommittedOrderPlacement, OrderPlacementError>> => {
        let activeRewardReservation: { readonly shopId: ShopId; readonly id: string } | null = null;
        try {
          const existing = await this.#database.transaction((transaction) =>
            transaction.orders.getByIdempotencyKey(draft.shopId, draft.checkoutIntentKey),
          );
          if (existing !== null) {
            const configuration = await this.#database.transaction((transaction) =>
              transaction.configuration.getForShop(existing.shopId),
            );
            if (configuration === null) {
              throw new Error(
                'Local configuration is unavailable while recovering a committed order.',
              );
            }
            return ok({ order: existing, replayed: true, configuration });
          }

          const contextResult = await this.#resolveContext();
          if (!contextResult.ok) return contextResult;
          const context = contextResult.value;
          const blockedActivity = businessDayActivityBlockMessage(
            context.day.startedAt,
            this.#runtime.now(),
          );
          if (blockedActivity !== null) {
            return err({ code: 'CONFLICT_ERROR', message: blockedActivity });
          }
          if (
            draft.shopId !== context.shopId ||
            draft.businessDayId !== context.day.id ||
            draft.draftScopeId.trim().length === 0
          ) {
            return err({
              code: 'CONFLICT_ERROR',
              message: 'The order draft does not belong to the active Business Day.',
            });
          }

          if (
            placement.source === 'POS' &&
            placement.expectedConfigurationVersion !== undefined &&
            placement.expectedConfigurationVersion !== context.configuration.version
          ) {
            return err({
              code: 'CONFLICT_ERROR',
              message:
                'The menu or checkout settings changed. Review the current total before placing this order.',
              currentConfigurationVersion: context.configuration.version,
            });
          }

          const onlinePaymentIntent =
            placement.source === 'ONLINE' ? placement.onlinePaymentIntent : undefined;
          const initialValidation = validateOrderDraft(
            draft,
            context.configuration,
            placement.source,
            onlinePaymentIntent,
          );
          if (!initialValidation.valid) {
            return err({
              code: 'VALIDATION_ERROR',
              message: initialValidation.issues[0]?.message ?? 'Order validation failed.',
              validationIssues: initialValidation.issues,
            });
          }

          let rewardReservation: OrderRewardReservation | null = null;
          const rewardRequest = draft.reward ?? null;
          const rewardRequested =
            rewardRequest !== null &&
            (rewardRequest.promotionId !== null || rewardRequest.loyaltyPointsToRedeem > 0);
          if (rewardRequested) {
            if (
              !Number.isSafeInteger(rewardRequest.loyaltyPointsToRedeem) ||
              rewardRequest.loyaltyPointsToRedeem < 0
            ) {
              return err({
                code: 'VALIDATION_ERROR',
                message: 'Loyalty redemption points are invalid.',
              });
            }

            const reserved = await this.#rewardAuthority.reserve({
              shopId: context.shopId,
              checkoutIntentId: draft.checkoutIntentKey,
              channel: placement.source,
              customerPhone:
                initialValidation.value.normalizedDeliveryPhone ??
                (draft.delivery.normalizedPhone.trim() ||
                  draft.delivery.displayPhone.trim() ||
                  null),
              promotionId: rewardRequest.promotionId,
              loyaltyPointsToRedeem: rewardRequest.loyaltyPointsToRedeem,
              items: draft.lines.map((line) => ({
                productId: line.productId,
                quantity: line.quantity,
                modifiers: line.modifiers.map((modifier) => ({
                  modifierId: modifier.modifierId,
                  quantity: modifier.quantity,
                })),
                comboBeverageProductIds: line.comboBeverages.map((beverage) => beverage.productId),
              })),
            });
            if (!reserved.ok) {
              return err({
                code: reserved.error.code,
                message: reserved.error.message,
              });
            }

            rewardReservation = reserved.value;
            activeRewardReservation = { shopId: context.shopId, id: rewardReservation.id };
            if (
              draft.discountMinor > ZERO_MONEY &&
              rewardReservation.snapshot.rewardDiscountMinor > ZERO_MONEY &&
              (!initialValidation.value.checkoutPolicy.allowDiscountStacking ||
                (rewardReservation.snapshot.promotion !== null &&
                  rewardReservation.snapshot.promotion.stackingPolicy !== 'ALLOW_CONFIGURED'))
            ) {
              await this.#releaseRewardQuietly(context.shopId, rewardReservation.id);
              activeRewardReservation = null;
              return err({
                code: 'REWARD_NOT_AVAILABLE',
                message:
                  'The published checkout and promotion policies do not allow reward and manual discounts to stack.',
              });
            }
          }

          const effectiveDraft: OrderDraft =
            rewardReservation === null
              ? draft
              : {
                  ...draft,
                  discountMinor: addMoney(
                    draft.discountMinor,
                    rewardReservation.snapshot.rewardDiscountMinor,
                  ),
                };
          const validation = validateOrderDraft(
            effectiveDraft,
            context.configuration,
            placement.source,
            onlinePaymentIntent,
          );
          if (!validation.valid) {
            if (rewardReservation !== null) {
              await this.#releaseRewardQuietly(context.shopId, rewardReservation.id);
              activeRewardReservation = null;
            }
            return err({
              code: 'VALIDATION_ERROR',
              message: validation.issues[0]?.message ?? 'Order validation failed.',
              validationIssues: validation.issues,
            });
          }

          const preparedPayments =
            onlinePaymentIntent !== undefined
              ? []
              : preparePaymentParts(
                  effectiveDraft.payment,
                  context.configuration.paymentMethods,
                  validation.value.pricing.totalMinor,
                  {
                    channel: placement.source,
                    deliveryZoneId:
                      validation.value.orderType.behavior === 'DELIVERY'
                        ? effectiveDraft.delivery.zoneId
                        : null,
                    paymentMethodZoneRules: context.configuration.settings?.paymentMethodZoneRules,
                  },
                );
          const inventoryUsage = calculateInventoryConsumption(
            effectiveDraft,
            context.configuration,
          );

          if (rewardReservation !== null) {
            const claimed = await this.#rewardAuthority.claim({
              shopId: context.shopId,
              reservationId: rewardReservation.id,
              checkoutIntentId: draft.checkoutIntentKey,
            });
            if (!claimed.ok) {
              return err({
                code: claimed.error.code,
                message: claimed.error.message,
              });
            }
            rewardReservation = claimed.value;
            activeRewardReservation = { shopId: context.shopId, id: rewardReservation.id };
          }

          const committedAt = this.#runtime.now();

          const commitResult = await this.#database.transaction((transaction) =>
            this.#commitPreparedOrder({
              transaction,
              draft,
              placement,
              context,
              validation,
              preparedPayments,
              inventoryUsage,
              committedAt,
              rewardReservation,
              onlinePaymentIntent,
            }),
          );

          activeRewardReservation = null;
          return ok({
            order: commitResult.order,
            replayed: commitResult.replayed,
            configuration: context.configuration,
          });
        } catch (cause) {
          if (activeRewardReservation !== null) {
            await this.#releaseRewardQuietly(
              activeRewardReservation.shopId,
              activeRewardReservation.id,
            );
          }
          if (cause instanceof DomainInvariantError) {
            return err({ code: 'CONFLICT_ERROR', message: cause.message, cause });
          }
          return err({
            code: 'LOCAL_PERSISTENCE_ERROR',
            message: 'The order was not placed because the local durable commit failed.',
            cause,
          });
        }
      },
    );

    if (!committed.ok) return committed;

    return this.#finishCommittedPlacement(draft, committed.value);
  }

  /** Main-process typed LOCAL checkout: the durable command owns economic work;
   * the existing printer and cart housekeeping run after the same atomic commit. */
  async placeVerifiedLocalPosOrder(command: VerifiedPrimaryPosPlacement):Promise<OrderPlacementResult>{
    const draft=parseOrderDraft((command.input as {draft?:unknown}).draft);
    if(command.source!=='LOCAL'||command.commandId!==draft.checkoutIntentKey)
      return err({code:'CONFLICT_ERROR',message:'Checkout identity does not match the saved cart.'});
    let committed:VerifiedPrimaryPosOutcome;
    try{committed=await this.executeVerifiedPrimaryPosPlacement(command);}catch(cause){
      if(cause instanceof VerifiedPrimaryPosRejectedError)return err({code:'VALIDATION_ERROR',message:cause.message});
      return err({code:'LOCAL_PERSISTENCE_ERROR',message:'The checkout could not be confirmed. Keep the saved cart and retry.',cause});
    }
    try{
      const recovered=await this.#database.transaction(async tx=>({order:await tx.orders.getByIdempotencyKey(draft.shopId,draft.checkoutIntentKey),configuration:await tx.configuration.getForShop(draft.shopId)}));
      if(!recovered.order||!recovered.configuration)throw Error('Committed order evidence is unavailable.');
      return await this.#finishCommittedPlacement(draft,{order:recovered.order,configuration:recovered.configuration,replayed:committed.status==='REPLAYED_LOCALLY'});
    }catch(cause){return err({code:'LOCAL_PERSISTENCE_ERROR',message:'Order is saved. Keep the cart and retry to recover the receipt.',cause});}
  }

  async #finishCommittedPlacement(draft:OrderDraft,committed:CommittedOrderPlacement):Promise<OrderPlacementResult>{
    const warnings: string[] = [];
    if (!committed.replayed) {
      try {
        const printed = await this.#printer.print(committed.order);
        if (!printed.ok) warnings.push('PRINT_FAILED');
      } catch {
        warnings.push('PRINT_FAILED');
      }
    } else {
      warnings.push('PRINT_STATUS_UNKNOWN');
    }

    // Printing remains outside the business lock. Draft housekeeping does not:
    // two successful/replayed checkouts must not race each other or an active
    // cart edit across SQLite connections after the durable order commit.
    const reset = await this.#coordinator.runExclusive(() =>
      this.#resetDraftAfterCommit(draft, committed.configuration, warnings),
    );
    return ok({
      order: committed.order,
      replayed: committed.replayed,
      nextDraft: reset.nextDraft,
      postCommitWarnings: reset.warnings,
    });
  }

  async #commitPreparedOrder(input: {
    transaction: OperationsTransaction;
    draft: OrderDraft;
    placement: PlacementAuthority;
    context: ResolvedContext;
    validation: Extract<ReturnType<typeof validateOrderDraft>, { valid: true }>;
    preparedPayments: ReturnType<typeof preparePaymentParts>;
    inventoryUsage: ReturnType<typeof calculateInventoryConsumption>;
    committedAt: Instant;
    rewardReservation: OrderRewardReservation | null;
    onlinePaymentIntent: RequestedOnlinePaymentIntent | undefined;
  }) {
    const {
      transaction,
      draft,
      placement,
      context,
      validation,
      preparedPayments,
      inventoryUsage,
      committedAt,
      rewardReservation,
      onlinePaymentIntent,
    } = input;
    const operator = context.operator;
    const replay = await transaction.orders.getByIdempotencyKey(
      draft.shopId,
      draft.checkoutIntentKey,
    );
    if (replay !== null) return { order: replay, replayed: true } as const;

    const currentDay = await transaction.businessDays.getOpenForShop(context.shopId);
    if (
      currentDay === null ||
      currentDay.status !== 'OPEN' ||
      currentDay.id !== draft.businessDayId
    ) {
      throw new Error('The Business Day changed before checkout could commit.');
    }
    const blockedCommit = businessDayActivityBlockMessage(currentDay.startedAt, committedAt);
    if (blockedCommit !== null) {
      throw new DomainInvariantError(blockedCommit);
    }
    const currentConfiguration = await transaction.configuration.getForShop(context.shopId);
    if (
      currentConfiguration === null ||
      currentConfiguration.version !== context.configuration.version
    ) {
      throw new Error('The local configuration changed before checkout could commit.');
    }
    const currentWorker = await transaction.workers.getById(operator.id);
    if (
      currentWorker === null ||
      !currentWorker.active ||
      currentWorker.shopId !== context.shopId
    ) {
      throw new Error('The Current Operator is no longer valid for checkout.');
    }

    const inventoryItems = new Map(
      (await transaction.inventory.listItemsForShop(context.shopId)).map((item) => [item.id, item]),
    );
    for (const [itemId, requiredMicros] of inventoryUsage) {
      if (requiredMicros === 0) continue;
      const balance = await transaction.inventory.getBalance(itemId);
      if (balance.availableMicros < requiredMicros) {
        throw new DomainInvariantError(
          `Insufficient available stock for ${inventoryItems.get(itemId)?.name ?? 'a required ingredient'}. Review stock or remove the affected item from this order.`,
        );
      }
    }

    const allocated = allocateDisplayOrderNo(currentDay);
    const posOrderNumber =
      placement.source === 'POS'
        ? (await transaction.orders.listByBusinessDay(currentDay.id))
            .filter((order) => order.source === 'POS')
            .reduce(
              (max, order) => Math.max(max, order.posOrderNumber ?? order.displayOrderNo),
              0,
            ) + 1
        : undefined;
    if (posOrderNumber !== undefined && !Number.isSafeInteger(posOrderNumber))
      throw new DomainInvariantError('Visible POS order number overflowed its safe range.');
    const visibleLabel =
      posOrderNumber === undefined
        ? placement.source === 'ONLINE'
          ? placement.onlineOrderNumber
          : undefined
        : `POS-${posOrderNumber}`;
    const receiptIdentity = receiptIdentityForOrder(
      currentConfiguration,
      allocated.displayOrderNo,
      visibleLabel,
    );
    const orderId = placement.source === 'ONLINE' ? placement.orderId : this.#id<OrderId>();
    let customerContact: CustomerContact | null = null;
    if (
      validation.value.orderType.behavior === 'DELIVERY' &&
      validation.value.normalizedDeliveryPhone !== null
    ) {
      const existingContact = await transaction.customerContacts.getByNormalizedPhone(
        context.shopId,
        validation.value.normalizedDeliveryPhone,
      );
      customerContact = {
        id: existingContact?.id ?? this.#id<CustomerContactId>(),
        shopId: context.shopId,
        normalizedPhone: validation.value.normalizedDeliveryPhone,
        displayPhone:
          draft.delivery.displayPhone.trim() || validation.value.normalizedDeliveryPhone,
        name: draft.delivery.customerName.trim(),
        latestAddress: draft.delivery.address.trim(),
        latestZoneId: draft.delivery.zoneId,
        lastOrderAt: committedAt,
      };
      await transaction.customerContacts.put(customerContact);
    }

    const fulfillment = this.#buildFulfillment(
      draft,
      validation.value.orderType,
      validation.value.normalizedDeliveryPhone,
      customerContact,
    );
    const payments = this.#buildPayments(preparedPayments);
    const checkoutPaymentRules = preparedPayments.map((part) => ({
      paymentMethodId: part.method.id,
      channel: part.method.channel ?? 'BOTH',
      deliveryZoneId:
        validation.value.orderType.behavior === 'DELIVERY' ? draft.delivery.zoneId : null,
      zoneAllowed: true,
    }));
    const order: OrderSnapshot = {
      id: orderId,
      shopId: context.shopId,
      businessDayId: currentDay.id,
      displayOrderNo: allocated.displayOrderNo,
      ...(posOrderNumber === undefined ? {} : { posOrderNumber }),
      ...receiptIdentity,
      idempotencyKey: draft.checkoutIntentKey,
      status: 'ACTIVE',
      lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
      source: placement.source,
      ...(onlinePaymentIntent === undefined || placement.source !== 'ONLINE'
        ? {}
        : { onlinePaymentIntent, onlineCustomer: placement.onlineCustomer! }),
      ...(placement.source === 'ONLINE' && placement.onlineOrderNumber !== undefined
        ? { onlineOrderNumber: placement.onlineOrderNumber }
        : {}),
      operatorWorkerId: currentWorker.id,
      operatorName: currentWorker.displayName,
      createdAt: committedAt,
      fulfillment,
      items: draft.lines.map((line) => ({
        id: this.#id<OrderItemId>(),
        productId: line.productId,
        productName: line.productName,
        unitPriceMinor: line.unitPriceMinor,
        quantity: line.quantity,
        modifiers: line.modifiers,
        comboBeverages: line.comboBeverages,
        itemNote: line.itemNote,
      })),
      orderNote: draft.orderNote,
      itemsSubtotalMinor: validation.value.pricing.itemsSubtotalMinor,
      discountMinor: validation.value.pricing.discountMinor,
      deliveryFeeMinor: validation.value.pricing.deliveryFeeMinor,
      serviceChargeMinor: validation.value.pricing.serviceChargeMinor,
      taxMinor: validation.value.pricing.taxMinor,
      checkoutSnapshot: {
        configurationVersion: currentConfiguration.version,
        settingsVersion: validation.value.checkoutPolicy.settingsVersion,
        channel: placement.source,
        minimumOrderMinor: validation.value.checkoutPolicy.minimumOrderMinor,
        minimumOrderSatisfied: true,
        allowDiscountStacking: validation.value.checkoutPolicy.allowDiscountStacking,
        allowDeliveryFeeOverride: validation.value.checkoutPolicy.allowDeliveryFeeOverride,
        serviceChargeBps: validation.value.checkoutPolicy.serviceChargeBps,
        serviceChargeMinor: validation.value.pricing.serviceChargeMinor,
        taxBps: validation.value.checkoutPolicy.taxBps,
        taxMinor: validation.value.pricing.taxMinor,
        deliveryFeeMinor: validation.value.pricing.deliveryFeeMinor,
        discountMinor: validation.value.pricing.discountMinor,
        manualDiscountMinor: draft.discountMinor,
        rewardDiscountMinor: rewardReservation?.snapshot.rewardDiscountMinor ?? ZERO_MONEY,
        paymentRules: checkoutPaymentRules,
      },
      rewardReservationId: rewardReservation?.id ?? null,
      appliedRewardSnapshot: rewardReservation?.snapshot ?? null,
      totalMinor: validation.value.pricing.totalMinor,
      payments,
    };
    assertOrderSnapshotIntegrity(order);

    await transaction.businessDays.put(allocated.businessDay);
    await transaction.orders.insert(order);

    const inventoryMovements: InventoryMovement[] = [];
    for (const [itemId, consumedMicros] of inventoryUsage) {
      if (consumedMicros === 0) continue;
      const movement: InventoryMovement = {
        id: this.#id<InventoryMovementId>(),
        shopId: context.shopId,
        businessDayId: currentDay.id,
        itemId,
        movementType: 'ORDER_RESERVATION',
        quantityDeltaMicros: stockQuantityMicros(0),
        reservedDeltaMicros: stockQuantityMicros(consumedMicros),
        idempotencyKey: `order-reservation:${order.id}:${itemId}`,
        workerId: currentWorker.id,
        orderId: order.id,
        createdAt: committedAt,
        compensatesMovementId: null,
      };
      inventoryMovements.push(movement);
      await transaction.inventory.appendMovement(movement);
    }

    await transaction.audit.append(this.#orderAudit(order, committedAt));
    await transaction.outbox.append(
      this.#orderOutbox(
        order,
        customerContact,
        inventoryMovements,
        context.configuration.version,
        committedAt,
      ),
    );
    return { order, replayed: false } as const;
  }

  /** Internal stage only: exact primary journal command using unchanged order
   * validation, POS display numbering, inventory reservation and outbox logic.
   * Delivery and rewards remain unsupported until their typed authority gates. */
  async executeVerifiedPrimaryPosPlacement(
    command: VerifiedPrimaryPosPlacement,
  ): Promise<VerifiedPrimaryPosOutcome> {
    const c = structuredClone(command);
    return this.#coordinator.runExclusive(async () => {
      if (
        c.kind !== 'PLACE_ORDER' ||
        !['LOCAL', 'SECONDARY'].includes(c.source) ||
        c.expectedOrderRevision !== null ||
        !Number.isSafeInteger(c.expectedConfigurationVersion) ||
        c.expectedConfigurationVersion < 1 ||
        (c.source === 'LOCAL'
          ? c.requesterDeviceId !== c.writerDeviceId || c.serverInputDigest !== null
          : !c.serverInputDigest || !/^[a-f0-9]{64}$/.test(c.serverInputDigest)) ||
        c.input === null ||
        typeof c.input !== 'object' ||
        Array.isArray(c.input) ||
        Object.keys(c.input).length !== 1 ||
        !Object.hasOwn(c.input, 'draft') ||
        !('draft' in c.input)
      )
        throw Error('Invalid verified POS placement command.');
      const draft = parseOrderDraft(c.input['draft']);
      if (draft.shopId !== c.shopId || draft.businessDayId !== c.businessDayId)
        throw Error('Verified POS draft scope mismatch.');
      if (
        draft.reward &&
        (draft.reward.promotionId !== null || draft.reward.loyaltyPointsToRedeem > 0)
      )
        throw Error('Managed reward placement unavailable.');
      const executor = this.#database as OperationsDatabase & Partial<PrimaryPosExecutor>;
      if (typeof executor.executePrimaryCommand !== 'function')
        throw Error('Durable primary journal unavailable.');
      return executor.executePrimaryCommand(c, async (transaction) => {
        const shop = await transaction.shops.getById(c.shopId);
        const verification = await transaction.businessDays.getCanonicalVerification(
          c.businessDayId,
        );
        if (!shop?.active || verification?.match(/^(CONFLICT|RECOVERY_ONLY)/))
          throw Error('Verified POS day recovery required.');
        if (
          c.source === 'LOCAL' &&
          !(await transaction.workerSessions.listByBusinessDay(c.businessDayId)).some(
            (x) => x.workerId === c.workerId && x.endedAt === null,
          )
        )
          throw Error('Verified local POS actor has no active attendance.');
        const day = await transaction.businessDays.getOpenForShop(c.shopId);
        const configuration = await transaction.configuration.getForShop(c.shopId);
        const operator = await transaction.workers.getById(c.workerId);
        if (
          !day ||
          day.status !== 'OPEN' ||
          day.id !== c.businessDayId ||
          !configuration ||
          configuration.version !== c.expectedConfigurationVersion ||
          !operator ||
          !operator.active ||
          operator.shopId !== c.shopId
        )
          throw Error('Verified POS placement authority stale.');
        const committedAt = this.#runtime.now();
        const blocked = businessDayActivityBlockMessage(day.startedAt, committedAt);
        if (blocked)
          throw new VerifiedPrimaryPosRejectedError('BUSINESS_DAY_RECOVERY_REQUIRED', blocked);
        const context: ResolvedContext = { shopId: c.shopId, day, configuration, operator };
        const validation = validateOrderDraft(draft, configuration, 'POS');
        if (!validation.valid)
          throw new VerifiedPrimaryPosRejectedError(
            'VALIDATION_FAILED',
            validation.issues[0]?.message ?? 'Review the order and try again.',
          );
        if (validation.value.orderType.behavior === 'DELIVERY')
          throw Error('Managed delivery placement unavailable.');
        const preparedPayments = preparePaymentParts(
          draft.payment,
          configuration.paymentMethods,
          validation.value.pricing.totalMinor,
          {
            channel: 'POS',
            deliveryZoneId: null,
            paymentMethodZoneRules: configuration.settings?.paymentMethodZoneRules,
          },
        );
        const inventoryUsage = calculateInventoryConsumption(draft, configuration);
        // Classify only a conclusively failed pre-write stock check. Do not
        // translate persistence/COMMIT/transport errors into negative receipts.
        for (const [itemId, requiredMicros] of inventoryUsage) {
          if (
            requiredMicros > 0 &&
            (await transaction.inventory.getBalance(itemId)).availableMicros < requiredMicros
          )
            throw new VerifiedPrimaryPosRejectedError(
              'STOCK_UNAVAILABLE',
              'Insufficient available stock. Review the cart and try again.',
            );
        }
        const placed = await this.#commitPreparedOrder({
          transaction,
          draft,
          placement: {
            source: 'POS',
            expectedConfigurationVersion: c.expectedConfigurationVersion,
          },
          context,
          validation,
          preparedPayments,
          inventoryUsage,
          committedAt,
          rewardReservation: null,
          onlinePaymentIntent: undefined,
        });
        if (placed.replayed)
          throw Error('A different command already used the POS checkout intent.');
        return {
          orderId: placed.order.id,
          displayOrderNo: placed.order.displayOrderNo,
          posOrderNumber: placed.order.posOrderNumber ?? placed.order.displayOrderNo,
          status: placed.order.status,
        };
      });
    });
  }
  /** Trusted V3 claim returned to this primary by the authenticated server, never a mobile draft. */
  async executeVerifiedPrimaryOnlineAcceptance(
    command: ManagedOnlineAcceptanceCommand,
    canonicalClaim: unknown,
  ): Promise<VerifiedPrimaryPosOutcome> {
    const c = structuredClone(command);
    const claim = structuredClone(canonicalClaim);
    return this.#coordinator.runExclusive(async () => {
      assertManagedWriterIdentity(c);
      if (c.kind !== 'ACCEPT_ONLINE_ORDER' || c.expectedOrderRevision !== null)
        throw Error('Invalid verified online acceptance command.');
      const input = parseManagedOnlineAcceptanceInput(c.input);
      const executor = this.#database as OperationsDatabase & Partial<PrimaryPosExecutor>;
      if (typeof executor.executePrimaryCommand !== 'function')
        throw Error('Durable primary journal unavailable.');
      return executor.executePrimaryCommand(c, async (transaction) => {
        const request = parseCachedOnlineOrderRequest(claim);
        if (
          request.shopId !== c.shopId ||
          request.requestId !== input.requestId ||
          request.status !== 'PROCESSING' ||
          request.processingOrderId !== input.processingOrderId ||
          request.processingDeviceId !== c.writerDeviceId ||
          request.reservationOriginDeviceId !== c.writerDeviceId ||
          !request.onlineOrderNumber ||
          request.requestedTotalMinor === undefined ||
          !request.normalizedPhone ||
          !request.paymentAllocations ||
          request.deliveryFallbackUsed ||
          request.requestedShopId !== c.shopId ||
          request.promotionId != null ||
          (request.loyaltyPointsToRedeem ?? 0) > 0
        )
          throw Error('Canonical managed online claim authority is unavailable or stale.');
        const shop = await transaction.shops.getById(c.shopId);
        const verification = await transaction.businessDays.getCanonicalVerification(
          c.businessDayId,
        );
        const day = await transaction.businessDays.getOpenForShop(c.shopId);
        const configuration = await transaction.configuration.getForShop(c.shopId);
        const operator = await transaction.workers.getById(c.workerId);
        if (
          !shop?.active ||
          verification?.match(/^(CONFLICT|RECOVERY_ONLY)/) ||
          !day ||
          day.status !== 'OPEN' ||
          day.id !== c.businessDayId ||
          !configuration ||
          configuration.version !== c.expectedConfigurationVersion ||
          !operator?.active ||
          operator.shopId !== c.shopId
        )
          throw Error('Managed online acceptance authority stale.');
        if (
          c.source === 'LOCAL' &&
          !(await transaction.workerSessions.listByBusinessDay(c.businessDayId)).some(
            (x) => x.workerId === c.workerId && x.endedAt === null,
          )
        )
          throw Error('Local worker attendance unavailable.');
        const committedAt = this.#runtime.now();
        const blocked = businessDayActivityBlockMessage(day.startedAt, committedAt);
        if (blocked) throw Error(blocked);
        const context: ResolvedContext = { shopId: c.shopId, day, configuration, operator };
        const types = configuration.orderTypes.filter(
          (t) =>
            t.active &&
            t.shopId === c.shopId &&
            t.behavior ===
              (request.fulfillmentPreference === 'DELIVERY' ? 'DELIVERY' : 'TAKE_AWAY'),
        );
        if (types.length !== 1) throw Error('Canonical fulfillment type unavailable or ambiguous.');
        const draftScopeId = 'online-order:' + request.requestId;
        const draft = prepareOnlineOrderAcceptanceDraft({
          request,
          workspace: {
            shopId: c.shopId,
            businessDayId: c.businessDayId,
            configuration,
            operator: { id: operator.id, displayName: operator.displayName },
            draft: createEmptyOrderDraft({
              shopId: c.shopId,
              businessDayId: c.businessDayId,
              draftScopeId,
              configuration,
              now: committedAt,
              checkoutIntentKey: request.requestId,
            }),
            recoveryState: 'NONE',
            parkedDrafts: [],
          },
          confirmation: {
            orderTypeId: types[0]!.id,
            deliveryZoneId:
              request.fulfillmentPreference === 'DELIVERY' ? request.deliveryZoneId : null,
            finalDeliveryFeeMinor:
              request.fulfillmentPreference === 'DELIVERY' && request.deliveryFeeMinor !== null
                ? moneyMinor(request.deliveryFeeMinor)
                : null,
            payment: { mode: 'NONE' },
          },
          runtime: { now: () => committedAt, createUuid: () => this.#runtime.createUuid() },
        });
        const intent = parseRequestedOnlinePaymentIntent({
          requestedTotalMinor: request.requestedTotalMinor,
          paymentPreference: request.paymentPreference,
          paymentAllocations: request.paymentAllocations,
        });
        const validation = validateOrderDraft(draft, configuration, 'ONLINE', intent);
        if (!validation.valid)
          throw Error(validation.issues[0]?.message ?? 'Canonical online order validation failed.');
        const placed = await this.#commitPreparedOrder({
          transaction,
          draft,
          placement: {
            source: 'ONLINE',
            orderId: input.processingOrderId,
            onlineOrderNumber: request.onlineOrderNumber,
            onlinePaymentIntent: intent,
            onlineCustomer: {
              name: request.customerName.trim(),
              normalizedPhone: request.normalizedPhone,
            },
          },
          context,
          validation,
          preparedPayments: [],
          inventoryUsage: calculateInventoryConsumption(draft, configuration),
          committedAt,
          rewardReservation: null,
          onlinePaymentIntent: intent,
        });
        if (placed.replayed)
          throw Error('A different command already accepted this online request.');
        return {
          orderId: placed.order.id,
          onlineOrderNumber: request.onlineOrderNumber,
          status: placed.order.status,
          revision: 0,
        };
      });
    });
  }

  async reprintOrder(orderId: OrderId): Promise<Result<OrderSnapshot, ApplicationError>> {
    const lookup = await this.#coordinator.runExclusive(
      async (): Promise<Result<OrderSnapshot, ApplicationError>> => {
        try {
          const order = await this.#database.transaction((transaction) =>
            transaction.orders.getById(orderId),
          );
          if (order === null) {
            return err({ code: 'NOT_FOUND', message: 'The saved order could not be found.' });
          }
          return ok(order);
        } catch (cause) {
          return err({
            code: 'LOCAL_PERSISTENCE_ERROR',
            message: 'The saved order could not be loaded for reprint.',
            cause,
          });
        }
      },
    );
    if (!lookup.ok) return lookup;

    try {
      const printed = await this.#printer.print(lookup.value);
      if (!printed.ok) return err({ code: 'PRINT_ERROR', message: printed.message });
      return lookup;
    } catch (cause) {
      return err({
        code: 'PRINT_ERROR',
        message: 'The saved order is intact, but the receipt could not be printed.',
        cause,
      });
    }
  }

  async #workspaceResult(input: {
    readonly shopId: ShopId;
    readonly day: OpenBusinessDay;
    readonly configuration: OperationsConfigurationSnapshot;
    readonly operator: Worker;
    readonly draft: OrderDraft;
    readonly recoveryState: OrdersWorkspace['recoveryState'];
  }): Promise<OrdersWorkspaceResult> {
    const parkedDrafts = await this.#draftStore.listParked(input.shopId, input.day.id);
    return ok({
      shopId: input.shopId,
      businessDayId: input.day.id,
      configuration: input.configuration,
      operator: { id: input.operator.id, displayName: input.operator.displayName },
      draft: input.draft,
      recoveryState: input.recoveryState,
      parkedDrafts: parkedDrafts.map(parkedOrderSummary),
    });
  }

  async #recoverCommittedDraftOnLoad(
    committedDraft: OrderDraft,
    configuration: OperationsConfigurationSnapshot,
  ): Promise<OrderDraft> {
    const key = orderDraftKey(committedDraft);
    const current = await this.#draftStore.get(key);
    if (current !== null && current.checkoutIntentKey !== committedDraft.checkoutIntentKey) {
      return current;
    }

    const candidate = createEmptyOrderDraft({
      shopId: committedDraft.shopId,
      businessDayId: committedDraft.businessDayId,
      draftScopeId: committedDraft.draftScopeId,
      configuration,
      now: this.#runtime.now(),
      checkoutIntentKey: this.#runtime.createUuid(),
    });
    if (current !== null) await this.#draftStore.delete(key);
    await this.#draftStore.put(candidate);
    return candidate;
  }

  async #resetDraftAfterCommit(
    committedDraft: OrderDraft,
    configuration: OperationsConfigurationSnapshot,
    initialWarnings: readonly string[],
  ): Promise<DraftResetResult> {
    const warnings = [...initialWarnings];
    const key = orderDraftKey(committedDraft);
    const candidate = createEmptyOrderDraft({
      shopId: committedDraft.shopId,
      businessDayId: committedDraft.businessDayId,
      draftScopeId: committedDraft.draftScopeId,
      configuration,
      now: this.#runtime.now(),
      checkoutIntentKey: this.#runtime.createUuid(),
    });
    try {
      const current = await this.#draftStore.get(key);
      if (current !== null && current.checkoutIntentKey !== committedDraft.checkoutIntentKey) {
        warnings.push('DRAFT_SCOPE_ADVANCED');
        return { nextDraft: current, warnings };
      }
      if (current !== null) await this.#draftStore.delete(key);
      await this.#draftStore.put(candidate);
      return { nextDraft: candidate, warnings };
    } catch {
      warnings.push('DRAFT_RESET_FAILED');
      return { nextDraft: candidate, warnings };
    }
  }

  async #releaseRewardQuietly(shopId: ShopId, reservationId: string): Promise<void> {
    try {
      await this.#rewardAuthority.release({ shopId, reservationId });
    } catch {
      // Canonical reservation expiry remains the fallback for abandoned leases.
    }
  }

  async #resolveContext(): Promise<Result<ResolvedContext, ApplicationError>> {
    const shops = await this.#readModel.listActiveShops();
    const shop = shops.length === 1 ? shops[0] : undefined;
    if (shop === undefined) {
      return err({
        code: 'CONFLICT_ERROR',
        message: 'This device is not assigned to exactly one active shop.',
      });
    }
    const state = await this.#database.transaction(async (transaction) => {
      const day = await transaction.businessDays.getOpenForShop(shop.id);
      const configuration = await transaction.configuration.getForShop(shop.id);
      return { day, configuration };
    });
    if (state.day === null || state.day.status !== 'OPEN') {
      return err({ code: 'CONFLICT_ERROR', message: 'No active Business Day.' });
    }
    if (state.configuration === null) {
      return err({
        code: 'CONFLICT_ERROR',
        message: 'Menu data is syncing. Orders will be available automatically when ready.',
      });
    }
    if (
      (
        await this.#database.transaction(
          (tx) =>
            tx.businessDays.getCanonicalVerification?.(state.day!.id) ?? Promise.resolve(null),
        )
      )?.match(/^(CONFLICT|RECOVERY_ONLY)/)
    )
      return err({
        code: 'CONFLICT_ERROR',
        message:
          'Business Day recovery required; reconcile and close the recovered day before new activity. Local events have been preserved.',
      });
    const session = await this.#readModel.getOpenWorkerSession(state.day.id);
    if (session === null || session.endedAt !== null) {
      return err({ code: 'CONFLICT_ERROR', message: 'A Current Operator is required.' });
    }
    const worker = await this.#database.transaction((transaction) =>
      transaction.workers.getById(session.workerId),
    );
    if (worker === null || !worker.active || worker.shopId !== shop.id) {
      return err({ code: 'CONFLICT_ERROR', message: 'The Current Operator is unavailable.' });
    }
    return ok({
      shopId: shop.id,
      day: state.day,
      configuration: state.configuration,
      operator: worker,
    });
  }

  #buildFulfillment(
    draft: OrderDraft,
    orderType: OperationsConfigurationSnapshot['orderTypes'][number],
    normalizedDeliveryPhone: string | null,
    customerContact: CustomerContact | null,
  ): OrderFulfillmentSnapshot {
    if (orderType.behavior !== 'DELIVERY') {
      return {
        orderTypeId: orderType.id,
        orderTypeLabel: orderType.name,
        behavior: orderType.behavior,
        customerPhone: normalizedDeliveryPhone ?? '',
        ...(draft.delivery.customerName.trim()
          ? { customerName: draft.delivery.customerName.trim() }
          : {}),
        delivery: null,
      };
    }
    if (
      draft.delivery.zoneId === null ||
      normalizedDeliveryPhone === null ||
      customerContact === null
    ) {
      throw new Error(
        'Validated Delivery order is missing its customer, zone, or normalized phone.',
      );
    }
    return {
      orderTypeId: orderType.id,
      orderTypeLabel: orderType.name,
      behavior: 'DELIVERY',
      delivery: {
        customerContactId: customerContact.id,
        customerName: draft.delivery.customerName.trim(),
        normalizedPhone: normalizedDeliveryPhone,
        address: draft.delivery.address.trim(),
        zoneId: draft.delivery.zoneId,
        zoneLabel: draft.delivery.zoneLabel,
        configuredFeeMinor: draft.delivery.configuredFeeMinor,
        finalFeeMinor: draft.delivery.finalFeeMinor,
      },
    };
  }

  #buildPayments(prepared: ReturnType<typeof preparePaymentParts>): readonly PaymentPart[] {
    return prepared.map((part) => {
      if (part.method.logicType === 'CASH') {
        if (part.receivedMinor === null || part.changeMinor === null) {
          throw new Error('Prepared Cash payment is missing received/change amounts.');
        }
        return {
          id: this.#id<PaymentId>(),
          method: { ...part.method, logicType: 'CASH' },
          allocatedMinor: part.allocatedMinor,
          receivedMinor: part.receivedMinor,
          changeMinor: part.changeMinor,
          reference: part.reference,
          manuallyConfirmed: part.manualConfirmed,
        };
      }
      return {
        id: this.#id<PaymentId>(),
        method: { ...part.method, logicType: part.method.logicType },
        allocatedMinor: part.allocatedMinor,
        receivedMinor: null,
        changeMinor: null,
        reference: part.reference,
        manuallyConfirmed: part.manualConfirmed,
      };
    });
  }

  #orderAudit(order: OrderSnapshot, createdAt: Instant): AuditEvent {
    return {
      id: this.#id<AuditEventId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      eventType: 'ORDER_PLACED',
      workerId: order.operatorWorkerId,
      createdAt,
      details: {
        orderId: order.id,
        displayOrderNo: order.displayOrderNo,
        totalMinor: order.totalMinor,
        idempotencyKey: order.idempotencyKey,
      },
    };
  }

  #orderOutbox(
    order: OrderSnapshot,
    customerContact: CustomerContact | null,
    inventoryMovements: readonly InventoryMovement[],
    configurationVersion: number,
    createdAt: Instant,
  ): OutboxEvent {
    const payload = {
      eventType: 'ORDER_PLACED',
      version: 1,
      order,
      customerContactUpsert: customerContact,
      inventoryMovements,
      configurationVersion,
    } satisfies OperationsSyncPayloadV1;
    return {
      id: this.#id<OutboxEventId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      aggregateRevision: 0,
      eventType: 'ORDER_PLACED',
      idempotencyKey: `order-placed:${order.id}`,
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
