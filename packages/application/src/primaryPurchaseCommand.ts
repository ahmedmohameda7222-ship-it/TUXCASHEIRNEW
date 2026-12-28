import type { ShopId, BusinessDayId, DeviceId, WorkerId, WorkerSessionId } from '@tux/domain';
import {
  parseOperationsPurchaseInput,
  type OperationsPurchaseInput,
  type DirectPurchaseWorkspace,
} from './operationsPurchases';

/** Internal native scope only. The worker/session authority is established by
 * the primary login adapter; a renderer may supply only the purchase fields. */
export interface VerifiedPrimaryPurchaseScope {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly workerId: WorkerId;
  readonly workerSessionId: WorkerSessionId;
}
export interface VerifiedPrimaryPurchaseDraft extends VerifiedPrimaryPurchaseScope {
  readonly input: OperationsPurchaseInput;
  readonly expectedUnitFactors: readonly {
    readonly inventoryItemId: string;
    readonly factorMicros: number;
  }[];
}
/** Use the existing genuine purchase parser and the unit the cashier actually
 * selected in the last authorized workspace. The backend rechecks that exact
 * factor and supplier before posting; stale values are not silently replaced. */
export function prepareVerifiedPrimaryPurchase(
  value: unknown,
  scope: VerifiedPrimaryPurchaseScope,
  workspace: DirectPurchaseWorkspace,
): VerifiedPrimaryPurchaseDraft {
  const input = parseOperationsPurchaseInput(value);
  if (workspace.shopId !== scope.shopId || workspace.businessDayId !== scope.businessDayId)
    throw Error('Purchase Business Day changed. Reopen Purchases.');
  if (
    input.supplierId !== null &&
    !workspace.suppliers.some((s) => s.id === input.supplierId && s.active)
  )
    throw Error('Purchase supplier is unavailable.');
  const seen = new Set<string>();
  const expectedUnitFactors = input.lines.map((line) => {
    if (seen.has(line.inventoryItemId)) throw Error('Duplicate purchase item.');
    seen.add(line.inventoryItemId);
    const item = workspace.inventoryItems.find((i) => i.id === line.inventoryItemId);
    const units =
      item?.purchaseUnits.filter(
        (u) => u.label.trim().toLowerCase() === line.purchaseUnitLabel.trim().toLowerCase(),
      ) ?? [];
    if (
      units.length !== 1 ||
      !Number.isSafeInteger(units[0]!.baseMicrosPerPurchaseUnit) ||
      units[0]!.baseMicrosPerPurchaseUnit < 1
    )
      throw Error('Purchase unit changed. Review the saved draft.');
    const factorMicros = units[0]!.baseMicrosPerPurchaseUnit;
    const scaled = BigInt(line.quantityMicros) * BigInt(factorMicros);
    if (scaled % 1000000n !== 0n || scaled / 1000000n > BigInt(Number.MAX_SAFE_INTEGER))
      throw Error('Purchase unit quantity cannot be represented exactly.');
    return { inventoryItemId: line.inventoryItemId, factorMicros };
  });
  return { ...scope, input, expectedUnitFactors };
}
