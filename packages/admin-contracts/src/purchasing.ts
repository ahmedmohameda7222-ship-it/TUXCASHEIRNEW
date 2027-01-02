export const PURCHASE_ORDER_STATUSES = [
  'DRAFT',
  'ORDERED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED',
] as const;

export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export type AdminSupplier = {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly active: boolean;
  readonly version?: number;
};

export type AdminSupplierInventoryItem = {
  readonly supplierId: string;
  readonly inventoryItemId: string;
  readonly supplierSku: string | null;
  readonly purchaseUnitLabel: string;
  readonly baseMicrosPerPurchaseUnit: number;
  readonly lastUnitCostMinor: number | null;
  readonly active: boolean;
};

export type AdminPurchaseOrderLine = {
  readonly id: string;
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly unitLabel: string;
  readonly purchaseUnitLabel: string;
  readonly baseMicrosPerPurchaseUnit: number;
  readonly orderedPurchaseUnitsMicros: number;
  readonly receivedPurchaseUnitsMicros: number;
  readonly returnedPurchaseUnitsMicros: number;
  readonly orderedBaseMicros: number;
  readonly receivedBaseMicros: number;
  readonly returnedBaseMicros: number;
  readonly remainingBaseMicros: number;
  readonly expectedPurchaseUnitCostMinor: number;
  readonly expectedUnitCostMinor: number;
};

export type AdminPurchaseOrder = {
  readonly id: string;
  readonly shopId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly status: PurchaseOrderStatus;
  readonly reference: string | null;
  readonly expectedDeliveryDate: string | null;
  readonly version: number;
  readonly orderedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly AdminPurchaseOrderLine[];
};

export type AdminPurchasingInventoryItem = {
  readonly id: string;
  readonly name: string;
  readonly unitLabel: string;
  readonly purchaseUnits: readonly {
    readonly label: string;
    readonly baseMicrosPerPurchaseUnit: number;
  }[];
};

export type AdminPurchasingWorkspace = {
  readonly shopId: string;
  readonly suppliers: readonly AdminSupplier[];
  readonly inventoryItems: readonly AdminPurchasingInventoryItem[];
  readonly purchaseOrders: readonly AdminPurchaseOrder[];
};

export type CreateSupplierInput = {
  readonly shopId: string;
  readonly commandId: string;
  readonly name: string;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
};

export type ManageSupplierInput = {
  readonly shopId: string;
  readonly supplierId: string;
  readonly expectedVersion: number;
  readonly type: 'supplier.update' | 'supplier.archive' | 'supplier.restore';
  readonly payload: {
    readonly name?: string;
    readonly contactName?: string | null;
    readonly phone?: string | null;
    readonly email?: string | null;
  };
  readonly commandId: string;
};

export type CreatePurchaseOrderInput = {
  readonly shopId: string;
  readonly supplierId: string;
  readonly reference: string | null;
  readonly expectedDeliveryDate: string | null;
  readonly lines: readonly {
    readonly inventoryItemId: string;
    readonly purchaseUnitLabel: string;
    readonly orderedPurchaseUnitsMicros: number;
    readonly expectedPurchaseUnitCostMinor: number;
  }[];
  readonly commandId: string;
};

export type UpdatePurchaseOrderInput = {
  readonly shopId: string;
  readonly purchaseOrderId: string;
  readonly expectedVersion: number;
  readonly reference: string | null;
  readonly expectedDeliveryDate: string | null;
};

export type ReplaceDraftPurchaseOrderLinesInput = {
  readonly shopId: string;
  readonly purchaseOrderId: string;
  readonly expectedVersion: number;
  readonly commandId: string;
  readonly lines: CreatePurchaseOrderInput['lines'];
};

export type CancelPurchaseOrderInput = {
  readonly shopId: string;
  readonly purchaseOrderId: string;
  readonly expectedVersion: number;
  readonly commandId: string;
};

export type ReceivePurchaseInput = {
  readonly shopId: string;
  readonly purchaseOrderId: string;
  readonly commandId: string;
  readonly supplierReference: string | null;
  readonly lines: readonly {
    readonly lineId: string;
    readonly receivedPurchaseUnitsMicros: number;
    readonly purchaseUnitCostMinor: number;
  }[];
};

export type ReturnPurchaseInput = {
  readonly shopId: string;
  readonly purchaseOrderId: string;
  readonly commandId: string;
  readonly supplierReference: string | null;
  readonly lines: readonly {
    readonly lineId: string;
    readonly returnedPurchaseUnitsMicros: number;
  }[];
};

export type PurchasingCommandResult =
  | {
      readonly ok: true;
      readonly supplierId?: string;
      readonly purchaseOrderId?: string;
      readonly receiptId?: string;
      readonly returnId?: string;
      readonly status?: PurchaseOrderStatus;
      readonly version?: number;
      readonly idempotentReplay?: boolean;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly currentVersion?: number;
      readonly lineId?: string;
      readonly remainingBaseMicros?: number;
      readonly returnableBaseMicros?: number;
    };

/** Bounded, persisted receipt/return chronology for a single authorized PO. */
export type AdminPurchaseOrderHistory = {
  shopId: string;
  purchaseOrderId: string;
  truncated: boolean;
  events: readonly {
    id: string;
    type: 'RECEIPT' | 'RETURN';
    occurredAt: string;
    supplierReference: string | null;
    lines: readonly {
      purchaseOrderLineId: string;
      quantityPurchaseUnitsMicros: number;
      /** Actual supplier cost per purchase unit, in minor currency units (receipts only). */
      purchaseUnitCostMinor: number | null;
    }[];
  }[];
};

/** Actual posted purchasing records. Legacy receipts never pretend payment evidence exists. */
export type DirectPurchaseLine = {
  readonly id: string;
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly unitLabel: string;
  readonly purchaseUnitLabel: string;
  readonly baseMicrosPerPurchaseUnit: number;
  readonly quantityMicros: number;
  readonly baseQuantityMicros: number;
  readonly unitCostMinor: number;
  readonly baseUnitCostMinor: number;
  readonly totalMinor: number;
  readonly returnedQuantityMicros?: number;
};

export type DirectPurchasePayment = {
  readonly id: string;
  readonly amountMinor: number;
  readonly paidFrom: 'CASH' | 'OTHER';
  readonly actorName: string;
  readonly createdAt: string;
};

export type DirectPurchaseReturn = {
  readonly id: string;
  readonly reason: string;
  readonly createdAt: string;
  readonly actorName: string;
  readonly totalMinor: number;
  readonly refundMinor: number;
  readonly refundFrom: 'CASH' | 'OTHER' | null;
  readonly lines: readonly { lineId: string; quantityMicros: number; totalMinor: number }[];
};

export type ReturnDirectPurchaseInput = {
  readonly purchaseId: string;
  readonly reason: string;
  readonly lines: readonly { lineId: string; quantityMicros: number }[];
  readonly refundFrom: 'CASH' | 'OTHER' | null;
};

export type DirectPurchase = {
  readonly id: string;
  readonly shopId: string;
  readonly supplierId: string | null;
  readonly supplierName: string | null;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorKind: 'ADMIN' | 'OPERATIONS';
  readonly createdAt: string;
  readonly reference: string | null;
  readonly note: string | null;
  readonly status: 'RECORDED' | 'CANCELLED';
  readonly totalMinor: number;
  readonly paidMinor: number | null;
  readonly outstandingMinor: number | null;
  readonly cancelledAt: string | null;
  readonly cancelledByName: string | null;
  readonly cancelReason: string | null;
  readonly legacy?: boolean;
  readonly paymentKnown?: boolean;
  readonly lines: readonly DirectPurchaseLine[];
  readonly payments: readonly DirectPurchasePayment[];
  readonly returnedMinor?: number;
  readonly returns?: readonly DirectPurchaseReturn[];
};

export type DirectPurchaseWorkspace = {
  readonly shopId: string;
  readonly suppliers: readonly AdminSupplier[];
  readonly inventoryItems: readonly AdminPurchasingInventoryItem[];
  readonly purchases: readonly DirectPurchase[];
  readonly businessDayId?: string | null;
  readonly purchasePaymentsMinor?: number;
  readonly purchaseCashPaymentsMinor?: number;
  readonly truncated?: boolean;
  readonly nextOffset?: number | null;
  readonly supplierBalances?: readonly { supplierId: string; outstandingMinor: number }[];
};

export type DirectPurchaseLineInput = {
  readonly inventoryItemId: string;
  readonly purchaseUnitLabel: string;
  readonly quantityMicros: number;
  readonly unitCostMinor: number;
  /** Present only when the operator entered the line total; unitCostMinor is its rounded display quote. */
  readonly totalCostMinor?: number;
};

export type CreateDirectPurchaseInput = {
  readonly supplierId: string | null;
  readonly note: string | null;
  readonly lines: readonly DirectPurchaseLineInput[];
  readonly paidAmountMinor: number;
  readonly paidFrom: 'CASH' | 'OTHER' | null;
};

export type DirectPurchaseCommandResult =
  | { readonly ok: true; readonly purchaseId: string; readonly idempotentReplay?: boolean }
  | { readonly ok: false; readonly code: string };
