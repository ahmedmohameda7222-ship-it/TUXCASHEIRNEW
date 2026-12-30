import type { OperationsPurchaseIdentity } from './operationsPurchases';
import {
  DomainInvariantError,
  buildEndDayReconciliationProjection,
  calculateEndDayFinancialProjection,
  closeBusinessDay,
  endDayReconciliationMethods,
  hasMeaningfulOrderDraft,
  normalizeEndDayVarianceReason,
  operationsSyncPayloadJson,
  parseEntityId,
  type AuditEvent,
  type AuditEventId,
  type BusinessDay,
  type BusinessDayId,
  type EndDayActualPayment,
  type EntityId,
  type Instant,
  type JsonValue,
  type MoneyMinor,
  type OpenBusinessDay,
  type OperationsConfigurationSnapshot,
  type OperationsSyncPayloadV1,
  type OutboxEvent,
  type OutboxEventId,
  type PaymentLogicType,
  type PaymentMethodId,
  type Reconciliation,
  type ReconciliationId,
  type ReconciliationLine,
  type ReasonCodeSnapshot,
  type ShopId,
  type Worker,
  type WorkerSession,
} from '@tux/domain';
import type {
  ExpenseLedgerStore,
  OperationsDatabase,
  OperatorSessionReadModel,
  OrderDraftStore,
} from '@tux/persistence';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import type { ApplicationError } from './errors';
import { err, ok, type Result } from './result';

export interface EndDayRuntime {
  now(): Instant;
  createUuid(): string;
}

export interface EndDayPaymentMethod {
  readonly id: PaymentMethodId;
  readonly label: string;
  readonly logicType: PaymentLogicType;
}

export interface EndDayReviewedDraft {
  readonly draftScopeId: string;
  readonly checkoutIntentKey: string;
  readonly revision: number;
  readonly updatedAt: Instant;
  readonly items: readonly { readonly name: string; readonly quantity: number }[];
}

export type EndDayGate =
  | {
      readonly kind: 'ACTIVE_ORDERS_BLOCKED';
      readonly businessDayId: BusinessDayId;
      readonly activeOrderNos: readonly number[];
      /** Visible references for new orders; optional for legacy IPC clients. */
      readonly activeOrderLabels?: readonly string[];
    }
  | {
      readonly kind: 'UNFINISHED_DRAFT';
      readonly businessDayId: BusinessDayId;
    }
  | {
      readonly kind: 'OTHER_DRAFTS_BLOCKED';
      readonly businessDayId: BusinessDayId;
      readonly otherDraftCount: number;
      readonly otherDrafts: readonly EndDayReviewedDraft[];
    }
  | {
      readonly kind: 'PARKED_DRAFTS_BLOCKED';
      readonly businessDayId: BusinessDayId;
      readonly parkedDraftCount: number;
    }
  | {
      readonly kind: 'READY';
      readonly businessDayId: BusinessDayId;
      readonly paymentMethods: readonly EndDayPaymentMethod[];
    };

export interface EndDayVarianceInput {
  readonly paymentMethodId: PaymentMethodId;
  readonly reason: string | null;
  readonly reasonCodeId?: string;
}

export type EndDayCashVarianceReason = ReasonCodeSnapshot & {
  readonly family: 'CASH_VARIANCE';
};

export interface EndDayPreviewLine {
  readonly paymentMethod: EndDayPaymentMethod;
  readonly expectedMinor: MoneyMinor;
  readonly actualMinor: MoneyMinor;
  readonly differenceMinor: MoneyMinor;
  readonly varianceReason: string | null;
  readonly varianceReasonCode?: EndDayCashVarianceReason;
}

export interface EndDayPurchaseProjection {
  readonly totalMinor: MoneyMinor;
  readonly cashMinor: MoneyMinor;
}

export interface EndDayPreview {
  readonly purchaseProjection?: EndDayPurchaseProjection;
  readonly businessDayId: BusinessDayId;
  readonly completedCount: number;
  readonly cancelledCount: number;
  readonly returnedCount: number;
  /** Internal reporting value. The Operations final review does not display this. */
  readonly recognizedSalesMinor: MoneyMinor;
  readonly totalExpensesMinor: MoneyMinor;
  readonly cashExpensesMinor: MoneyMinor;
  readonly cashVarianceReasons: readonly EndDayCashVarianceReason[];
  readonly lines: readonly EndDayPreviewLine[];
}

export interface EndDayCloseResultValue {
  readonly businessDayId: BusinessDayId;
  readonly closedAt: Instant;
  readonly replayed: boolean;
  readonly syncIssue?: string;
  readonly syncPending?: boolean;
}

export type EndDayGateResult = Result<EndDayGate, ApplicationError>;
export type EndDayPreviewResult = Result<EndDayPreview, ApplicationError>;
export type EndDayCloseResult = Result<EndDayCloseResultValue, ApplicationError>;

interface EndDayContext {
  readonly shopId: ShopId;
  readonly day: OpenBusinessDay;
  readonly configuration: OperationsConfigurationSnapshot;
  readonly operator: Worker;
  readonly session: Extract<WorkerSession, { endedAt: null }>;
}

function persistenceError(message: string, cause: unknown): ApplicationError {
  return { code: 'LOCAL_PERSISTENCE_ERROR', message, cause };
}

function cashVarianceReasons(
  configuration: OperationsConfigurationSnapshot,
): readonly EndDayCashVarianceReason[] {
  return (configuration.reasonCodes ?? [])
    .filter((reason) => reason.active && reason.family === 'CASH_VARIANCE')
    .map((reason) => ({
      id: reason.id,
      key: reason.key,
      family: 'CASH_VARIANCE',
      label: reason.label,
      version: reason.version,
      scope: reason.scope,
    }));
}

function normalizedDraftScopeId(value: string): string {
  const scope = value.trim();
  if (scope.length === 0 || scope.length > 200) {
    throw new DomainInvariantError('Orders draft scope is invalid for End Day.');
  }
  return scope;
}

export type EndDayPurchasePaymentsProvider = (
  identity: OperationsPurchaseIdentity,
) => Promise<{ totalMinor: MoneyMinor; cashMinor: MoneyMinor }>;

export type EndDayCanonicalVerifier = (
  shopId: ShopId,
  dayId: BusinessDayId,
) => Promise<'ONLINE' | 'OFFLINE'>;
export async function cacheVerifiedPurchaseProjection(
  database: OperationsDatabase,
  dayId: BusinessDayId,
  projection: EndDayPurchaseProjection,
): Promise<void> {
  if (
    !Number.isSafeInteger(projection.totalMinor) ||
    !Number.isSafeInteger(projection.cashMinor) ||
    projection.totalMinor < 0 ||
    projection.cashMinor < 0 ||
    projection.cashMinor > projection.totalMinor
  )
    throw new Error('Invalid canonical purchase-payment projection.');
  await database.transaction(async (tx) => {
    const marker = await tx.businessDays.getCanonicalVerification?.(dayId);
    if (marker && /^(RECOVERY_ONLY:)?[a-f0-9]{64}$/i.test(marker))
      await tx.businessDays.putCanonicalPurchaseProjection?.(dayId, projection);
  });
}
function expectedFinancialPreview(preview: EndDayPreview): string {
  return JSON.stringify({
    day: preview.businessDayId,
    sales: preview.recognizedSalesMinor,
    expenses: preview.totalExpensesMinor,
    purchase: preview.purchaseProjection,
    lines: [...preview.lines]
      .map((x) => [x.paymentMethod.id, x.expectedMinor])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  });
}
export class OperationsEndDayService {
  readonly #database: OperationsDatabase;
  readonly #readModel: OperatorSessionReadModel;
  readonly #draftStore: OrderDraftStore;
  readonly #expenseStore: ExpenseLedgerStore;
  readonly #runtime: EndDayRuntime;
  readonly #coordinator: ApplicationCommandCoordinator;
  #lastVerifiedPreview: string | null = null;

  constructor(
    database: OperationsDatabase,
    readModel: OperatorSessionReadModel,
    draftStore: OrderDraftStore,
    expenseStore: ExpenseLedgerStore,
    runtime: EndDayRuntime,
    coordinator = new ApplicationCommandCoordinator(),
    private readonly purchasePaymentsProvider?: EndDayPurchasePaymentsProvider,
    private readonly verifyCanonicalDay?: EndDayCanonicalVerifier,
  ) {
    this.#database = database;
    this.#readModel = readModel;
    this.#draftStore = draftStore;
    this.#expenseStore = expenseStore;
    this.#runtime = runtime;
    this.#coordinator = coordinator;
  }

  async beginEndDay(draftScopeId: string): Promise<EndDayGateResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const context = await this.#resolveCurrentContext();
        if (!context.ok) return context;
        return ok(await this.#gate(context.value, normalizedDraftScopeId(draftScopeId)));
      } catch (cause) {
        return this.#validationOrPersistence(cause, 'Could not start the local End Day workflow.');
      }
    });
  }

  async discardDraft(
    draftScopeId: string,
    reviewed?: Pick<EndDayReviewedDraft, 'checkoutIntentKey' | 'revision' | 'updatedAt'> & {
      readonly businessDayId: BusinessDayId;
    },
  ): Promise<Result<true, ApplicationError>> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const context = await this.#resolveCurrentContext();
        if (!context.ok) return context;
        const key = {
          shopId: context.value.shopId,
          businessDayId: context.value.day.id,
          draftScopeId: normalizedDraftScopeId(draftScopeId),
        };
        if (reviewed) {
          if (
            reviewed.businessDayId !== key.businessDayId ||
            !(await this.#draftStore.deleteReviewed(key, reviewed))
          )
            return err({
              code: 'CONFLICT_ERROR',
              message:
                'The reviewed draft changed. Check the unfinished orders again before discarding.',
            });
        } else await this.#draftStore.delete(key);
        return ok(true as const);
      } catch (cause) {
        return this.#validationOrPersistence(
          cause,
          'The unfinished draft could not be discarded locally.',
        );
      }
    });
  }

  async previewReconciliation(input: {
    readonly businessDayId: BusinessDayId;
    readonly draftScopeId: string;
    readonly actualPayments: readonly EndDayActualPayment[];
  }): Promise<EndDayPreviewResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const context = await this.#resolveExpectedOpenContext(input.businessDayId);
        if (!context.ok) return context;
        const gate = await this.#gate(context.value, normalizedDraftScopeId(input.draftScopeId));
        if (gate.kind !== 'READY') return err(this.#gateError(gate));
        let mode: 'ONLINE' | 'OFFLINE' = 'ONLINE';
        try {
          mode =
            (await this.verifyCanonicalDay?.(context.value.shopId, context.value.day.id)) ??
            'ONLINE';
        } catch (cause) {
          return err({
            code: 'REMOTE_SYNC_ERROR',
            message:
              cause instanceof Error
                ? cause.message
                : 'Canonical Business Day verification failed.',
          });
        }
        const preview = await this.#preview(context.value, input.actualPayments, [], false, mode);
        if (this.verifyCanonicalDay) this.#lastVerifiedPreview = expectedFinancialPreview(preview);
        return ok(preview);
      } catch (cause) {
        return this.#validationOrPersistence(
          cause,
          'Could not calculate local End Day reconciliation.',
        );
      }
    });
  }

  async closeDay(input: {
    readonly businessDayId: BusinessDayId;
    readonly draftScopeId: string;
    readonly actualPayments: readonly EndDayActualPayment[];
    readonly varianceReasons: readonly EndDayVarianceInput[];
    readonly purchaseProjection?: EndDayPurchaseProjection;
  }): Promise<EndDayCloseResult> {
    return this.#coordinator.runExclusive(async () => {
      try {
        const existingDay = await this.#database.transaction((transaction) =>
          transaction.businessDays.getById(input.businessDayId),
        );
        if (existingDay === null) {
          return err({ code: 'NOT_FOUND', message: 'The Business Day was not found.' });
        }
        if (existingDay.status === 'CLOSED') {
          return ok({
            businessDayId: existingDay.id,
            closedAt: existingDay.endedAt,
            replayed: true,
          });
        }

        const context = await this.#resolveExpectedOpenContext(input.businessDayId);
        if (!context.ok) return context;
        const draftScopeId = normalizedDraftScopeId(input.draftScopeId);
        const gate = await this.#gate(context.value, draftScopeId);
        if (gate.kind !== 'READY') return err(this.#gateError(gate));

        let mode: 'ONLINE' | 'OFFLINE' = 'ONLINE';
        try {
          mode =
            (await this.verifyCanonicalDay?.(context.value.shopId, context.value.day.id)) ??
            'ONLINE';
        } catch (cause) {
          return err({
            code: 'REMOTE_SYNC_ERROR',
            message:
              cause instanceof Error
                ? cause.message
                : 'Canonical Business Day verification failed.',
          });
        }
        const preview = await this.#preview(
          context.value,
          input.actualPayments,
          input.varianceReasons,
          true,
          mode,
        );
        if (
          this.verifyCanonicalDay &&
          this.#lastVerifiedPreview !== expectedFinancialPreview(preview)
        )
          throw new DomainInvariantError(
            'Business Day totals changed or were not reviewed. Preview reconciliation again before closing.',
          );
        if (
          preview.purchaseProjection &&
          (!input.purchaseProjection ||
            preview.purchaseProjection.totalMinor !== input.purchaseProjection.totalMinor ||
            preview.purchaseProjection.cashMinor !== input.purchaseProjection.cashMinor)
        ) {
          throw new DomainInvariantError(
            'Purchase payments changed. Go back and review reconciliation before ending the day.',
          );
        }
        const closedAt = this.#runtime.now();
        const reconciliation = this.#buildReconciliation(context.value, preview, closedAt);
        const closedDay = closeBusinessDay(context.value.day, closedAt, context.value.operator.id);
        const closedSession: WorkerSession = { ...context.value.session, endedAt: closedAt };
        const auditEvents = this.#auditEvents(context.value, reconciliation, preview, closedAt);
        const outboxEvents = this.#outboxEvents(
          context.value,
          reconciliation,
          closedDay,
          closedSession,
          closedAt,
          preview.purchaseProjection,
        );

        const finalGate = await this.#gate(context.value, draftScopeId);
        if (finalGate.kind !== 'READY') return err(this.#gateError(finalGate));

        await this.#database.transaction(async (transaction) => {
          const currentDay = await transaction.businessDays.getById(context.value.day.id);
          const currentOpen = await transaction.businessDays.getOpenForShop(context.value.shopId);
          if (
            currentDay === null ||
            currentDay.status !== 'OPEN' ||
            currentOpen === null ||
            currentOpen.id !== context.value.day.id
          ) {
            throw new Error('The Business Day changed before End Day could commit.');
          }
          if (
            (await transaction.orders.listByBusinessDay(context.value.day.id)).some(
              (order) => order.status === 'ACTIVE',
            )
          ) {
            throw new Error('An Active order appeared before End Day could commit.');
          }

          await transaction.reconciliations.put(reconciliation);
          await transaction.workerSessions.put(closedSession);
          await transaction.businessDays.put(closedDay);
          for (const audit of auditEvents) await transaction.audit.append(audit);
          for (const event of outboxEvents) await transaction.outbox.append(event);
        });

        try {
          await this.#draftStore.delete({
            shopId: context.value.shopId,
            businessDayId: context.value.day.id,
            draftScopeId,
          });
        } catch {
          // Closed-day draft cleanup is best-effort after the atomic close.
        }

        return ok({ businessDayId: context.value.day.id, closedAt, replayed: false });
      } catch (cause) {
        if (cause instanceof DomainInvariantError) {
          return err({ code: 'VALIDATION_ERROR', message: cause.message, cause });
        }
        return err({
          code: 'LOCAL_PERSISTENCE_ERROR',
          message: 'The Business Day remains open because the local End Day commit failed.',
          cause,
        });
      }
    });
  }

  async #gate(context: EndDayContext, draftScopeId: string): Promise<EndDayGate> {
    const orders = await this.#database.transaction((transaction) =>
      transaction.orders.listByBusinessDay(context.day.id),
    );
    const activeOrders = orders
      .filter((order) => order.status === 'ACTIVE')
      .sort((left, right) => left.displayOrderNo - right.displayOrderNo);
    if (activeOrders.length > 0) {
      const activeOrderNos = activeOrders.map((order) => order.displayOrderNo);
      const hasVisibleReferences = activeOrders.some(
        (order) => order.displayOrderLabel !== undefined || order.onlineOrderNumber !== undefined,
      );
      return {
        kind: 'ACTIVE_ORDERS_BLOCKED',
        businessDayId: context.day.id,
        activeOrderNos,
        ...(hasVisibleReferences
          ? {
              activeOrderLabels: activeOrders.map(
                (order) =>
                  order.displayOrderLabel ?? order.onlineOrderNumber ?? `#${order.displayOrderNo}`,
              ),
            }
          : {}),
      };
    }

    const draft = await this.#draftStore.get({
      shopId: context.shopId,
      businessDayId: context.day.id,
      draftScopeId,
    });
    if (hasMeaningfulOrderDraft(draft)) {
      return { kind: 'UNFINISHED_DRAFT', businessDayId: context.day.id };
    }

    const otherDrafts = (
      await this.#draftStore.listByBusinessDay(context.shopId, context.day.id)
    ).filter((other) => other.draftScopeId !== draftScopeId && hasMeaningfulOrderDraft(other));
    if (otherDrafts.length > 0) {
      return {
        kind: 'OTHER_DRAFTS_BLOCKED',
        businessDayId: context.day.id,
        otherDraftCount: otherDrafts.length,
        otherDrafts: otherDrafts.map((draft) => ({
          draftScopeId: draft.draftScopeId,
          checkoutIntentKey: draft.checkoutIntentKey,
          revision: draft.revision,
          updatedAt: draft.updatedAt,
          items: draft.lines.map((line) => ({ name: line.productName, quantity: line.quantity })),
        })),
      };
    }
    const parkedDrafts = await this.#draftStore.listParked(context.shopId, context.day.id);
    if (parkedDrafts.length > 0) {
      return {
        kind: 'PARKED_DRAFTS_BLOCKED',
        businessDayId: context.day.id,
        parkedDraftCount: parkedDrafts.length,
      };
    }

    return {
      kind: 'READY',
      businessDayId: context.day.id,
      paymentMethods: endDayReconciliationMethods(context.configuration).map((method) => ({
        id: method.id,
        label: method.displayName,
        logicType: method.logicType,
      })),
    };
  }

  async #preview(
    context: EndDayContext,
    actualPayments: readonly EndDayActualPayment[],
    varianceReasons: readonly EndDayVarianceInput[],
    requireReasons: boolean,
    authorityMode: 'ONLINE' | 'OFFLINE' = 'ONLINE',
  ): Promise<EndDayPreview> {
    const [orders, expenses] = await Promise.all([
      this.#database.transaction((transaction) =>
        transaction.orders.listByBusinessDay(context.day.id),
      ),
      this.#expenseStore.listByBusinessDay(context.day.id),
    ]);
    if (orders.some((order) => order.status === 'ACTIVE')) {
      throw new DomainInvariantError('Active orders must be resolved before End Day.');
    }
    let purchasePayments;
    try {
      if (authorityMode === 'OFFLINE' && this.purchasePaymentsProvider) {
        purchasePayments = await this.#database.transaction(
          (tx) =>
            tx.businessDays.getCanonicalPurchaseProjection?.(context.day.id) ??
            Promise.resolve(null),
        );
        if (purchasePayments === null) throw new Error('No verified purchase-payment baseline.');
      } else {
        purchasePayments = await this.purchasePaymentsProvider?.({
          shopId: context.shopId,
          businessDayId: context.day.id,
          sessionId: context.session.id,
          workerId: context.operator.id,
        });
        if (purchasePayments && this.verifyCanonicalDay)
          await cacheVerifiedPurchaseProjection(this.#database, context.day.id, purchasePayments);
      }
    } catch {
      throw new DomainInvariantError(
        'Purchase payments could not be verified. Reconnect before ending the day.',
      );
    }
    const financial = calculateEndDayFinancialProjection({
      orders,
      expenses,
      configuration: context.configuration,
      ...(purchasePayments ? { purchasePayments } : {}),
    });
    const projected = buildEndDayReconciliationProjection(
      financial.expectedPayments,
      actualPayments,
    );
    const varianceByMethod = new Map(
      varianceReasons.map((entry) => [entry.paymentMethodId, entry] as const),
    );
    const configuredCashVarianceReasons = cashVarianceReasons(context.configuration);
    return {
      businessDayId: context.day.id,
      completedCount: orders.filter((order) => order.status === 'DONE').length,
      cancelledCount: orders.filter((order) => order.status === 'CANCELLED').length,
      returnedCount: orders.filter((order) => order.status === 'RETURNED').length,
      recognizedSalesMinor: financial.recognizedSalesMinor,
      totalExpensesMinor: financial.totalExpensesMinor,
      cashExpensesMinor: financial.cashExpensesMinor,
      ...(purchasePayments ? { purchaseProjection: purchasePayments } : {}),
      cashVarianceReasons: configuredCashVarianceReasons,
      lines: projected.map((line): EndDayPreviewLine => {
        const paymentMethod = {
          id: line.paymentMethodId,
          label: line.label,
          logicType: line.logicType,
        };
        const base = {
          paymentMethod,
          expectedMinor: line.expectedMinor,
          actualMinor: line.actualMinor,
          differenceMinor: line.differenceMinor,
        };
        if (!requireReasons || line.differenceMinor === 0) {
          return { ...base, varianceReason: null };
        }
        const varianceInput = varianceByMethod.get(line.paymentMethodId);
        if (configuredCashVarianceReasons.length > 0) {
          const selected = configuredCashVarianceReasons.find(
            (reason) => reason.id === varianceInput?.reasonCodeId,
          );
          if (selected === undefined) {
            throw new DomainInvariantError('A configured End Day variance reason is required.');
          }
          return {
            ...base,
            varianceReason: selected.label,
            varianceReasonCode: selected,
          };
        }
        return {
          ...base,
          varianceReason: normalizeEndDayVarianceReason(
            line.differenceMinor,
            varianceInput?.reason,
          ),
        };
      }),
    };
  }

  #buildReconciliation(
    context: EndDayContext,
    preview: EndDayPreview,
    createdAt: Instant,
  ): Reconciliation {
    return {
      id: this.#id<ReconciliationId>(),
      shopId: context.shopId,
      businessDayId: context.day.id,
      createdByWorkerId: context.operator.id,
      createdAt,
      lines: preview.lines.map((line): ReconciliationLine => ({
        paymentMethod: {
          id: line.paymentMethod.id,
          label: line.paymentMethod.label,
          logicType: line.paymentMethod.logicType,
        },
        expectedMinor: line.expectedMinor,
        actualMinor: line.actualMinor,
        differenceMinor: line.differenceMinor,
        varianceReason: line.varianceReason,
        ...(line.varianceReasonCode === undefined
          ? {}
          : { varianceReasonCode: line.varianceReasonCode }),
      })),
    };
  }

  #gateError(gate: Exclude<EndDayGate, { kind: 'READY' }>): ApplicationError {
    if (gate.kind === 'ACTIVE_ORDERS_BLOCKED') {
      return {
        code: 'CONFLICT_ERROR',
        message: `End Day is blocked by Active orders: ${(gate.activeOrderLabels ?? gate.activeOrderNos.map((number) => `#${number}`)).join(', ')}.`,
      };
    }
    if (gate.kind === 'OTHER_DRAFTS_BLOCKED') {
      return {
        code: 'CONFLICT_ERROR',
        message:
          'End Day is blocked by unfinished orders in another local workspace. Resolve them there first.',
      };
    }
    if (gate.kind === 'PARKED_DRAFTS_BLOCKED') {
      return {
        code: 'CONFLICT_ERROR',
        message: `End Day is blocked by ${gate.parkedDraftCount} parked order draft${gate.parkedDraftCount === 1 ? '' : 's'}.`,
      };
    }
    return { code: 'CONFLICT_ERROR', message: 'End Day is blocked by an unfinished order draft.' };
  }

  async #resolveCurrentContext(): Promise<Result<EndDayContext, ApplicationError>> {
    try {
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
      return this.#contextForOpenDay(day);
    } catch (cause) {
      return err(persistenceError('Could not resolve the current End Day session.', cause));
    }
  }

  async #resolveExpectedOpenContext(
    businessDayId: BusinessDayId,
  ): Promise<Result<EndDayContext, ApplicationError>> {
    try {
      const day = await this.#database.transaction((transaction) =>
        transaction.businessDays.getById(businessDayId),
      );
      if (day === null)
        return err({ code: 'NOT_FOUND', message: 'The Business Day was not found.' });
      if (day.status !== 'OPEN') {
        return err({ code: 'ALREADY_CLOSED', message: 'The Business Day is already closed.' });
      }
      const open = await this.#database.transaction((transaction) =>
        transaction.businessDays.getOpenForShop(day.shopId),
      );
      if (open === null || open.id !== day.id) {
        return err({ code: 'CONFLICT_ERROR', message: 'The active Business Day changed.' });
      }
      return this.#contextForOpenDay(day);
    } catch (cause) {
      return err(persistenceError('Could not resolve the requested End Day session.', cause));
    }
  }

  async #contextForOpenDay(day: OpenBusinessDay): Promise<Result<EndDayContext, ApplicationError>> {
    if (
      (
        await this.#database.transaction(
          (tx) => tx.businessDays.getCanonicalVerification?.(day.id) ?? Promise.resolve(null),
        )
      )?.match(/^(CONFLICT|RECOVERY_ONLY_CONFLICT)$/)
    )
      return err({
        code: 'CONFLICT_ERROR',
        message: 'Business Day recovery required; local events have been preserved.',
      });
    const [configuration, session] = await Promise.all([
      this.#database.transaction((transaction) => transaction.configuration.getForShop(day.shopId)),
      this.#readModel.getOpenWorkerSession(day.id),
    ]);
    if (configuration === null) {
      return err({
        code: 'CONFLICT_ERROR',
        message: 'Local Operations configuration is unavailable.',
      });
    }
    if (session === null || session.endedAt !== null) {
      return err({ code: 'CONFLICT_ERROR', message: 'A Current Operator is required.' });
    }
    const worker = await this.#database.transaction((transaction) =>
      transaction.workers.getById(session.workerId),
    );
    if (worker === null || !worker.active || worker.shopId !== day.shopId) {
      return err({ code: 'CONFLICT_ERROR', message: 'The Current Operator is unavailable.' });
    }
    return ok({
      shopId: day.shopId,
      day,
      configuration,
      operator: worker,
      session: session as Extract<WorkerSession, { endedAt: null }>,
    });
  }

  #auditEvents(
    context: EndDayContext,
    reconciliation: Reconciliation,
    preview: EndDayPreview,
    createdAt: Instant,
  ): readonly AuditEvent[] {
    return [
      {
        id: this.#id<AuditEventId>(),
        shopId: context.shopId,
        businessDayId: context.day.id,
        aggregateType: 'RECONCILIATION',
        aggregateId: reconciliation.id,
        eventType: 'RECONCILIATION_RECORDED',
        workerId: context.operator.id,
        createdAt,
        details: this.#reconciliationAuditPayload(reconciliation, preview),
      },
      {
        id: this.#id<AuditEventId>(),
        shopId: context.shopId,
        businessDayId: context.day.id,
        aggregateType: 'BUSINESS_DAY',
        aggregateId: context.day.id,
        eventType: 'BUSINESS_DAY_CLOSED',
        workerId: context.operator.id,
        createdAt,
        details: {
          recognizedSalesMinor: preview.recognizedSalesMinor,
          totalExpensesMinor: preview.totalExpensesMinor,
          completedCount: preview.completedCount,
          cancelledCount: preview.cancelledCount,
          returnedCount: preview.returnedCount,
        },
      },
      {
        id: this.#id<AuditEventId>(),
        shopId: context.shopId,
        businessDayId: context.day.id,
        aggregateType: 'WORKER_SESSION',
        aggregateId: context.session.id,
        eventType: 'WORKER_SIGNED_OUT',
        workerId: context.operator.id,
        createdAt,
        details: { reason: 'END_DAY' },
      },
    ];
  }

  #outboxEvents(
    context: EndDayContext,
    reconciliation: Reconciliation,
    closedDay: BusinessDay,
    closedSession: WorkerSession,
    createdAt: Instant,
    purchaseProjection?: EndDayPurchaseProjection,
  ): readonly OutboxEvent[] {
    return [
      this.#outboxEvent(
        context,
        reconciliation.id,
        'RECONCILIATION',
        'RECONCILIATION_RECORDED',
        `reconciliation-recorded:${context.day.id}`,
        { eventType: 'RECONCILIATION_RECORDED', version: 1, reconciliation },
        createdAt,
      ),
      this.#outboxEvent(
        context,
        context.day.id,
        'BUSINESS_DAY',
        'BUSINESS_DAY_CLOSED',
        `business-day-closed:${context.day.id}`,
        {
          eventType: 'BUSINESS_DAY_CLOSED',
          version: 1,
          businessDay: closedDay,
          ...(purchaseProjection ? { purchaseProjection } : {}),
        },
        createdAt,
      ),
      this.#outboxEvent(
        context,
        context.session.id,
        'WORKER_SESSION',
        'WORKER_SIGNED_OUT',
        `worker-session-end-day:${context.session.id}`,
        {
          eventType: 'WORKER_SIGNED_OUT',
          version: 1,
          session: closedSession,
          previousSession: null,
        },
        createdAt,
      ),
    ];
  }

  #outboxEvent(
    context: EndDayContext,
    aggregateId: string,
    aggregateType: string,
    eventType: OperationsSyncPayloadV1['eventType'],
    idempotencyKey: string,
    payload: OperationsSyncPayloadV1,
    createdAt: Instant,
  ): OutboxEvent {
    return {
      id: this.#id<OutboxEventId>(),
      shopId: context.shopId,
      businessDayId: context.day.id,
      aggregateType,
      aggregateId,
      aggregateRevision:
        eventType === 'BUSINESS_DAY_CLOSED' || eventType === 'WORKER_SIGNED_OUT' ? 1 : null,
      eventType,
      idempotencyKey,
      payloadVersion: 1,
      payload: operationsSyncPayloadJson(payload),
      createdAt,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      deliveredAt: null,
    };
  }

  #reconciliationAuditPayload(reconciliation: Reconciliation, preview: EndDayPreview): JsonValue {
    return {
      reconciliationId: reconciliation.id,
      businessDayId: reconciliation.businessDayId,
      recognizedSalesMinor: preview.recognizedSalesMinor,
      totalExpensesMinor: preview.totalExpensesMinor,
      cashExpensesMinor: preview.cashExpensesMinor,
      completedCount: preview.completedCount,
      cancelledCount: preview.cancelledCount,
      returnedCount: preview.returnedCount,
      lines: reconciliation.lines.map((line) => ({
        paymentMethodId: line.paymentMethod.id,
        expectedMinor: line.expectedMinor,
        actualMinor: line.actualMinor,
        differenceMinor: line.differenceMinor,
        varianceReason: line.varianceReason,
      })),
    };
  }

  #validationOrPersistence<ResultValue>(
    cause: unknown,
    fallback: string,
  ): Result<ResultValue, ApplicationError> {
    if (cause instanceof DomainInvariantError) {
      return err({ code: 'VALIDATION_ERROR', message: cause.message, cause });
    }
    return err(persistenceError(fallback, cause));
  }

  #id<Id extends EntityId>(): Id {
    return parseEntityId<Id>(this.#runtime.createUuid());
  }
}
