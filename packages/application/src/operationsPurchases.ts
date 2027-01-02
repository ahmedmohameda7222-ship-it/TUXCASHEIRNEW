import type {
  DirectPurchaseWorkspace,
  DirectPurchaseLineInput,
  DirectPurchaseCommandResult,
} from '@tux/admin-contracts';
import { moneyMinor, purchaseExactLineTotalMinor } from '@tux/domain';
export type {
  DirectPurchaseWorkspace,
  DirectPurchaseLineInput,
  DirectPurchaseCommandResult,
} from '@tux/admin-contracts';

export interface OperationsPurchaseInput {
  readonly commandId: string;
  readonly supplierId: string | null;
  readonly note: string | null;
  readonly paidFrom: 'CASH' | 'OTHER';
  readonly lines: readonly DirectPurchaseLineInput[];
}
export interface OperationsPurchaseIdentity {
  readonly shopId: string;
  readonly sessionId: string;
  readonly workerId: string;
  readonly businessDayId: string;
}
export type OperationsPurchaseScope = Pick<OperationsPurchaseIdentity, 'shopId' | 'workerId'>;
function assertExpectedWorker(identity: OperationsPurchaseIdentity, scope: unknown): void {
  const expected = object(scope);
  if (identity.workerId !== expected.workerId || identity.shopId !== expected.shopId)
    throw new Error('Worker changed. Reopen Purchases before continuing.');
}
type Transport = (
  method: 'GET' | 'POST',
  query: string,
  body?: Readonly<Record<string, unknown>>,
) => Promise<unknown>;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid purchase data.');
  return value as Record<string, unknown>;
}
function exactKeys(v: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(v).length !== keys.length || keys.some((k) => !(k in v)))
    throw new Error('Invalid purchase fields.');
}
function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
    throw new Error('Invalid purchase ID.');
  return value;
}
function integer(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error('Invalid purchase quantity or price.');
  return value;
}
export function purchaseLineTotalMinor(
  quantityMicros: number,
  unitCostMinor: number,
  totalCostMinor?: number,
): number {
  return purchaseExactLineTotalMinor(quantityMicros, unitCostMinor, totalCostMinor);
}
export function parseOperationsPurchaseInput(value: unknown): OperationsPurchaseInput {
  const v = object(value);
  exactKeys(v, ['commandId', 'supplierId', 'note', 'paidFrom', 'lines']);
  if (v.note !== null && (typeof v.note !== 'string' || v.note.length > 500))
    throw new Error('Invalid purchase note.');
  if (v.paidFrom !== 'CASH' && v.paidFrom !== 'OTHER')
    throw new Error('A fully paid purchase source is required.');
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > 50)
    throw new Error('Add between 1 and 50 purchase items.');
  const lines = v.lines.map((raw) => {
    const line = object(raw);
    exactKeys(line, [
      'inventoryItemId',
      'purchaseUnitLabel',
      'quantityMicros',
      'unitCostMinor',
      ...('totalCostMinor' in line ? ['totalCostMinor'] : []),
    ]);
    if (
      typeof line.purchaseUnitLabel !== 'string' ||
      !line.purchaseUnitLabel.trim() ||
      line.purchaseUnitLabel.length > 80
    )
      throw new Error('Select a supported unit.');
    return {
      inventoryItemId: uuid(line.inventoryItemId),
      purchaseUnitLabel: line.purchaseUnitLabel,
      quantityMicros: integer(line.quantityMicros, 1),
      unitCostMinor: integer(line.unitCostMinor, 0),
      ...('totalCostMinor' in line ? { totalCostMinor: integer(line.totalCostMinor, 0) } : {}),
    };
  });
  const total = lines.reduce(
    (sum, line) =>
      integer(
        sum + purchaseLineTotalMinor(line.quantityMicros, line.unitCostMinor, line.totalCostMinor),
        0,
      ),
    0,
  );
  if (total <= 0) throw new Error('Purchase total must be positive.');
  return {
    commandId: uuid(v.commandId),
    supplierId: v.supplierId === null ? null : uuid(v.supplierId),
    note: v.note as string | null,
    paidFrom: v.paidFrom,
    lines,
  };
}
export function parseOperationsPurchaseResult(value: unknown): DirectPurchaseCommandResult {
  const v = object(value);
  if (v.ok === true && typeof v.purchaseId === 'string')
    return {
      ok: true,
      purchaseId: v.purchaseId,
      ...(typeof v.idempotentReplay === 'boolean' ? { idempotentReplay: v.idempotentReplay } : {}),
    };
  if (v.ok === false && typeof v.code === 'string') return { ok: false, code: v.code };
  throw new Error('Purchase result was not confirmed. Retry the same submission.');
}
export class OperationsPurchasesService {
  constructor(
    private readonly identity: () => Promise<OperationsPurchaseIdentity>,
    private readonly transport: Transport,
  ) {}
  async loadWorkspace(scope: OperationsPurchaseScope): Promise<DirectPurchaseWorkspace> {
    const identity = await this.identity();
    assertExpectedWorker(identity, scope);
    return this.#loadForIdentity(identity);
  }
  async #loadForIdentity(identity: OperationsPurchaseIdentity): Promise<DirectPurchaseWorkspace> {
    const result = object(
      await this.transport(
        'GET',
        new URLSearchParams({
          shopId: identity.shopId,
          sessionId: identity.sessionId,
          workerId: identity.workerId,
        }).toString(),
      ),
    );
    if (
      result.shopId !== identity.shopId ||
      !Array.isArray(result.suppliers) ||
      !Array.isArray(result.inventoryItems) ||
      !Array.isArray(result.purchases)
    )
      throw new Error('Purchase workspace could not be verified.');
    for (const raw of result.inventoryItems) {
      const item = object(raw);
      uuid(item.id);
      if (
        typeof item.name !== 'string' ||
        typeof item.unitLabel !== 'string' ||
        !Array.isArray(item.purchaseUnits)
      )
        throw new Error('Invalid inventory item.');
      for (const rawUnit of item.purchaseUnits) {
        const unit = object(rawUnit);
        if (typeof unit.label !== 'string') throw new Error('Invalid purchase unit.');
        integer(unit.baseMicrosPerPurchaseUnit, 1);
      }
    }
    for (const raw of result.suppliers) {
      const supplier = object(raw);
      uuid(supplier.id);
      if (typeof supplier.name !== 'string' || typeof supplier.active !== 'boolean')
        throw new Error('Invalid supplier.');
    }
    for (const raw of result.purchases) {
      const purchase = object(raw);
      uuid(purchase.id);
      if (
        typeof purchase.actorName !== 'string' ||
        typeof purchase.createdAt !== 'string' ||
        Number.isNaN(Date.parse(purchase.createdAt)) ||
        (purchase.status !== 'RECORDED' && purchase.status !== 'CANCELLED') ||
        !Array.isArray(purchase.lines)
      )
        throw new Error('Invalid purchase history.');
      integer(purchase.totalMinor, 0);
      for (const rawLine of purchase.lines) {
        if (typeof object(rawLine).itemName !== 'string')
          throw new Error('Invalid purchase history item.');
      }
    }
    return result as DirectPurchaseWorkspace;
  }
  async recordPurchase(
    value: unknown,
    scope: OperationsPurchaseScope,
  ): Promise<DirectPurchaseCommandResult> {
    const input = parseOperationsPurchaseInput(value);
    const identity = await this.identity();
    assertExpectedWorker(identity, scope);
    const { shopId, sessionId, workerId } = identity;
    return parseOperationsPurchaseResult(
      await this.transport('POST', '', {
        type: 'purchase.create',
        shopId,
        sessionId,
        workerId,
        ...input,
      }),
    );
  }
  async paymentProjection(identity: OperationsPurchaseIdentity) {
    const result = await this.#loadForIdentity(identity);
    if (
      result.businessDayId !== identity.businessDayId ||
      typeof result.purchasePaymentsMinor !== 'number' ||
      typeof result.purchaseCashPaymentsMinor !== 'number'
    )
      throw new Error('Purchase payments could not be verified.');
    return {
      totalMinor: moneyMinor(result.purchasePaymentsMinor),
      cashMinor: moneyMinor(result.purchaseCashPaymentsMinor),
    };
  }
}
