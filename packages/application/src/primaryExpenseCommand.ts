import {
  businessDayActivityBlockMessage,
  calculateExpenseTotals,
  createManualExpense,
  deleteManualExpense,
  editManualExpense,
  instant,
  moneyMinor,
  operationsSyncPayloadJson,
  parseEntityId,
  type AuditEventId,
  type BusinessDayId,
  type DeviceId,
  type ExpenseId,
  type Instant,
  type JsonValue,
  type ManualExpenseRecord,
  type ManualExpenseValues,
  type OperationsSyncPayloadV1,
  type OutboxEventId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';
import type { OperationsTransaction } from '@tux/persistence';

/** Internal managed-primary adapter; not an HTTP/client permission boundary.
 * The native caller must establish the verified writer epoch, and derive
 * verifiedNow from the anchored native monotonic clock, never client Date.now. */
export interface VerifiedPrimaryExpenseCommand {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly commandId: string;
  readonly kind: 'RECORD_EXPENSE' | 'EDIT_EXPENSE' | 'DELETE_EXPENSE';
  readonly source: 'LOCAL' | 'SECONDARY';
  readonly requesterDeviceId: DeviceId;
  readonly workerId: WorkerId;
  readonly input: JsonValue;
  readonly serverInputDigest: string | null;
  readonly expectedOrderRevision: number | null;
  readonly expectedConfigurationVersion: number | null;
}
export interface PrimaryExpenseOutcome {
  readonly status: 'COMMITTED_LOCALLY' | 'REPLAYED_LOCALLY';
  readonly outcome: JsonValue;
  readonly receipts: readonly { eventId: string; writerSequence: number; payloadDigest: string }[];
}
interface PrimaryExpenseExecutor {
  executePrimaryCommand(
    command: VerifiedPrimaryExpenseCommand,
    work: (transaction: OperationsTransaction) => Promise<JsonValue>,
  ): Promise<PrimaryExpenseOutcome>;
}
export interface VerifiedPrimaryExpenseRuntime {
  verifiedNow(command: VerifiedPrimaryExpenseCommand): Instant;
  createUuid(): string;
}
const events = {
  RECORD_EXPENSE: 'EXPENSE_CREATED',
  EDIT_EXPENSE: 'EXPENSE_EDITED',
  DELETE_EXPENSE: 'EXPENSE_DELETED',
} as const;
const valueKeys = ['description', 'amountMinor', 'paidFrom', 'note'];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function strictInput(value: JsonValue, keys: string[]): Record<string, JsonValue> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    throw Error('Invalid verified expense input.');
  return value as Record<string, JsonValue>;
}
function values(input: Record<string, JsonValue>): ManualExpenseValues {
  if (
    typeof input.description !== 'string' ||
    typeof input.amountMinor !== 'number' ||
    (input.paidFrom !== 'CASH' && input.paidFrom !== 'OTHER') ||
    (input.note !== null && typeof input.note !== 'string')
  )
    throw Error('Invalid verified expense values.');
  return {
    description: input.description,
    amountMinor: moneyMinor(input.amountMinor),
    paidFrom: input.paidFrom,
    note: input.note,
  };
}

export async function executeVerifiedPrimaryExpense(
  database: PrimaryExpenseExecutor,
  command: VerifiedPrimaryExpenseCommand,
  runtime: VerifiedPrimaryExpenseRuntime,
): Promise<PrimaryExpenseOutcome> {
  const c = structuredClone(command);
  if (
    !Object.hasOwn(events, c.kind) ||
    c.source !== 'LOCAL' ||
    c.requesterDeviceId !== c.writerDeviceId ||
    c.serverInputDigest !== null ||
    c.expectedConfigurationVersion !== null ||
    !uuid.test(c.commandId)
  )
    throw Error('Invalid verified local expense command.');
  const edit = c.kind !== 'RECORD_EXPENSE';
  const input = strictInput(
    c.input,
    c.kind === 'RECORD_EXPENSE'
      ? valueKeys
      : c.kind === 'EDIT_EXPENSE'
        ? ['expenseId', 'expectedExpenseRevision', ...valueKeys]
        : ['expenseId', 'expectedExpenseRevision'],
  );
  if (
    edit
      ? typeof input.expenseId !== 'string' ||
        !uuid.test(input.expenseId) ||
        typeof input.expectedExpenseRevision !== 'number' ||
        !Number.isSafeInteger(input.expectedExpenseRevision) ||
        input.expectedExpenseRevision < 0 ||
        input.expectedExpenseRevision !== c.expectedOrderRevision
      : c.expectedOrderRevision !== null
  )
    throw Error('Invalid verified expense revision.');
  const expenseId = parseEntityId<ExpenseId>(edit ? (input.expenseId as string) : c.commandId);
  const desired = c.kind === 'DELETE_EXPENSE' ? null : values(input);
  // executePrimaryCommand returns existing exact immutable results before work;
  // never rerun a committed expense merely because connectivity/clock changed.
  return database.executePrimaryCommand(c, async (tx) => {
    const [shop, day, worker, verification, sessions] = await Promise.all([
      tx.shops.getById(c.shopId),
      tx.businessDays.getOpenForShop(c.shopId),
      tx.workers.getById(c.workerId),
      tx.businessDays.getCanonicalVerification(c.businessDayId),
      tx.workerSessions.listByBusinessDay(c.businessDayId),
    ]);
    if (
      !shop?.active ||
      !day ||
      day.id !== c.businessDayId ||
      day.status !== 'OPEN' ||
      verification?.match(/^(CONFLICT|RECOVERY_ONLY)/)
    )
      throw Error('Verified expense Business Day recovery required.');
    if (
      !worker?.active ||
      worker.shopId !== c.shopId ||
      !sessions.some(
        (s) =>
          s.shopId === c.shopId &&
          s.businessDayId === c.businessDayId &&
          s.workerId === c.workerId &&
          s.endedAt === null,
      )
    )
      throw Error('Verified local expense actor has no active attendance.');
    const at = instant(runtime.verifiedNow(c));
    if (Date.parse(at) < Date.parse(day.startedAt))
      throw Error('Verified expense clock before Business Day.');
    const blocked = businessDayActivityBlockMessage(day.startedAt, at);
    if (blocked) throw Error(blocked);
    const old = await tx.expenses.getById(expenseId);
    let expense: ManualExpenseRecord;
    if (!edit) {
      if (old !== null || desired === null) throw Error('Verified expense identity conflict.');
      expense = createManualExpense(
        {
          id: expenseId,
          shopId: c.shopId,
          businessDayId: c.businessDayId,
          createdByWorkerId: c.workerId,
          createdAt: at,
        },
        desired,
      );
    } else {
      if (
        !old ||
        old.kind !== 'MANUAL' ||
        old.shopId !== c.shopId ||
        old.businessDayId !== c.businessDayId ||
        old.lifecycle.revision !== c.expectedOrderRevision
      )
        throw Error('Verified expense identity or revision conflict.');
      if (Date.parse(at) < Date.parse(old.lifecycle.updatedAt ?? old.createdAt))
        throw Error('Verified expense clock precedes existing record.');
      expense =
        desired === null
          ? deleteManualExpense(old, at, c.workerId)
          : editManualExpense(old, desired, at, c.workerId);
    }
    // Do not write a ledger whose integer totals cannot be represented safely.
    calculateExpenseTotals([
      ...(await tx.expenses.listByBusinessDay(c.businessDayId)).filter((e) => e.id !== expenseId),
      expense,
    ]);
    const eventType = events[c.kind];
    const payload = { eventType, version: 1, expense } satisfies OperationsSyncPayloadV1;
    await tx.expenses.put(expense);
    await tx.audit.append({
      id: parseEntityId<AuditEventId>(runtime.createUuid()),
      shopId: c.shopId,
      businessDayId: c.businessDayId,
      aggregateType: 'EXPENSE',
      aggregateId: expense.id,
      eventType,
      workerId: c.workerId,
      createdAt: at,
      details: {
        expenseId: expense.id,
        description: expense.description,
        amountMinor: expense.amountMinor,
        paidFrom: expense.paidFrom,
        revision: expense.lifecycle.revision,
        softDeleted: expense.lifecycle.deletedAt !== null,
      },
    });
    await tx.outbox.append({
      id: parseEntityId<OutboxEventId>(runtime.createUuid()),
      shopId: c.shopId,
      businessDayId: c.businessDayId,
      aggregateType: 'EXPENSE',
      aggregateId: expense.id,
      aggregateRevision: expense.lifecycle.revision,
      eventType,
      idempotencyKey: `expense:${expense.id}:${expense.lifecycle.revision}:${eventType}`,
      payloadVersion: 1,
      payload: operationsSyncPayloadJson(payload),
      createdAt: at,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      deliveredAt: null,
    });
    return {
      expenseId: expense.id,
      revision: expense.lifecycle.revision,
      deleted: expense.lifecycle.deletedAt !== null,
    };
  });
}
