export type OfflineConflictDecision =
  'CONFIRM_LOCAL_SALE' | 'CONFIRM_LOCAL_SALE_FROM_COUNT' | 'CONFIRM_CANONICAL';
export type OfflineConflictCountAllocation = {
  readonly movementId: string;
  readonly quantityMicros: number;
};
export type AdminOfflineConflict = {
  readonly id: string;
  readonly kind: 'STOCK_SHORTAGE' | 'LIFECYCLE_CONFLICT';
  readonly status: 'AWAITING_EVIDENCE' | 'UNRESOLVED' | 'RESOLVED';
  readonly orderId: string;
  readonly businessDayId: string;
  readonly businessDayDate: string | null;
  readonly displayOrderNo: number | null;
  readonly localRevision: number | null;
  readonly localStatus: string | null;
  readonly canonicalStatus: string | null;
  readonly totalMinor: number | null;
  readonly detectedAt: string;
  readonly dayClosed: boolean;
  readonly availableDecisions: readonly OfflineConflictDecision[];
  readonly reason: string;
  readonly resolvedAt: string | null;
  readonly inventoryRequirements: readonly {
    readonly inventoryItemId: string;
    readonly itemName: string;
    readonly unitLabel: string;
    readonly requiredMicros: number;
    readonly candidates: readonly {
      readonly movementId: string;
      readonly createdAt: string;
      readonly remainingMicros: number;
      readonly note: string | null;
    }[];
  }[];
};
export type AdminOfflineConflicts = {
  readonly ok: true;
  readonly conflicts: readonly AdminOfflineConflict[];
};
export type ResolveOfflineConflictInput = {
  readonly shopId: string;
  readonly conflictId: string;
  readonly commandId: string;
  readonly decision: OfflineConflictDecision;
  readonly expectedLocalRevision: number;
  readonly note: string;
  readonly countAllocations: readonly OfflineConflictCountAllocation[];
};
export type ResolveOfflineConflictResult = {
  readonly ok: true;
  readonly conflictId: string;
  readonly idempotentReplay?: boolean;
};
