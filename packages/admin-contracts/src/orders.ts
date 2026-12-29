export type AdminOnlineOrderRequest = {
  id: string;
  shopId: string;
  status: 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED';
  customerName: string;
  normalizedPhone: string | null;
  fulfillmentPreference: string;
  paymentPreference: string;
  trustedItems: unknown;
  itemsSubtotalMinor: number;
  createdAt: string;
  resolvedAt: string | null;
  acceptedOrderId: string | null;
  rejectionReason: string | null;
  /** Authoritative customer-facing reference, absent on legacy responses. */
  onlineOrderNumber?: string | null;
  customerRejectionReason?: string | null;
  sourceFingerprint: string | null;
  catalogRevision: string;
};

export type AdminOnlineOrderRequestsResult = {
  shopId: string;
  rows: readonly AdminOnlineOrderRequest[];
  nextCursor: string | null;
};

export type AdminOrderBusinessDay = {
  id: string;
  shopId: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
};

export type AdminOrderBusinessDaysResult = {
  shopId: string;
  days: readonly AdminOrderBusinessDay[];
};

export const ADMIN_ORDER_STATUSES = ['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'] as const;
export type AdminOrderStatus = (typeof ADMIN_ORDER_STATUSES)[number];

export type AdminOrderSource = 'POS' | 'ONLINE';

export type AdminOrderSearchInput = {
  shopId: string;
  query?: string | null;
  statuses?: readonly AdminOrderStatus[];
  source?: AdminOrderSource | null;
  businessDayId?: string | null;
  from?: string | null;
  to?: string | null;
  cursor?: string | null;
  limit?: number;
};

export type AdminOrderSummary = {
  id: string;
  shopId: string;
  status: AdminOrderStatus;
  operationalRevision: number;
  source: AdminOrderSource;
  displayOrderNo: number;
  displayOrderLabel: string | null;
  createdAt: string;
  businessDayId?: string | null;
  operatorName?: string | null;
  itemsSubtotalMinor?: number;
  discountMinor?: number;
  serviceChargeMinor?: number;
  taxMinor?: number;
  totalMinor: number;
  customerName: string | null;
  normalizedPhone: string | null;
  orderTypeLabel: string;
  deliveryState?: string | null;
  dispatchedAt?: string | null;
  deliverySettlementDeferred?: boolean;
  /** Immutable recorded payment labels, empty if no payment is recorded. */
  paymentMethodLabels?: readonly string[];
};

/**
 * Full authorized shop aggregation, independent of any OrderSearchResult cursor/page.
 * Financial fields are nullable for users without finance.view and when zero paid orders
 * makes AOV mathematically undefined.
 */
export type AdminOrderKpisResult = {
  shopId: string;
  orderCount: number;
  activeOrderCount: number;
  netSalesMinor: number | null;
  averageOrderMinor: number | null;
  denominatorPaidOrderCount: number | null;
};

export type AdminOrderSearchResult = {
  shopId: string;
  rows: readonly AdminOrderSummary[];
  nextCursor: string | null;
};

export type AdminOrderReasonSnapshot = {
  id: string;
  key: string;
  label: string;
  family: 'CANCELLATION' | 'REFUND_RETURN' | 'DISCOUNT_COMP';
  configurationVersion: number;
};

export type AdminOrderPayment = {
  id: string;
  methodLabel: string;
  logicType: string;
  allocatedMinor: number;
  receivedMinor: number | null;
  changeMinor: number | null;
  refundAllowedSnapshot?: boolean;
  postedRefundMinor?: number;
  pendingRefundMinor?: number;
  remainingRefundableMinor?: number;
};

export type AdminOrderItemModifier = {
  id: string | null;
  label: string;
  quantity: number;
  unitPriceMinor: number;
};

export type AdminOrderItem = {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPriceMinor: number;
  itemNote: string | null;
  removedIngredients?: readonly { label: string }[];
  modifiers: readonly AdminOrderItemModifier[];
  comboBeverages: readonly { productId: string; label: string }[];
  postedReturnQuantity?: number;
  pendingReturnQuantity?: number;
  remainingReturnableQuantity?: number;
};

export type AdminOrderStatusEvent = {
  id: string;
  eventType: string;
  operationalRevision: number;
  fromStatus: AdminOrderStatus | null;
  toStatus: AdminOrderStatus;
  workerName: string | null;
  adminEmployeeId: string | null;
  reason: AdminOrderReasonSnapshot | null;
  note: string | null;
  createdAt: string;
};

export type AdminOrderFinancialEvent = {
  id: string;
  kind: 'REFUND' | 'RETURN';
  state: 'PENDING_APPROVAL' | 'APPROVED' | 'EXECUTING' | 'POSTED' | 'REJECTED' | 'FAILED';
  amountMinor: number;
  approvalRequestId: string | null;
  paymentId?: string | null;
  requestedByEmployeeId?: string | null;
  approvedByEmployeeId?: string | null;
  decidedAt?: string | null;
  executedAt?: string | null;
  decisionReason?: string | null;
  returnItems?: readonly {
    orderItemId: string;
    productName: string;
    quantity: number;
    valuationMinor: number;
  }[];
  reason: AdminOrderReasonSnapshot;
  note?: string | null;
  createdAt: string;
};

export type AdminOrderDetail = {
  id: string;
  shopId: string;
  status: AdminOrderStatus;
  operationalRevision: number;
  source: AdminOrderSource;
  displayOrderNo: number;
  displayOrderLabel: string | null;
  createdAt: string;
  businessDayId?: string | null;
  operatorName?: string | null;
  itemsSubtotalMinor?: number;
  discountMinor?: number;
  serviceChargeMinor?: number;
  taxMinor?: number;
  totalMinor: number;
  customer: {
    contactId: string | null;
    name: string | null;
    normalizedPhone: string | null;
  } | null;
  fulfillment: {
    orderTypeLabel: string;
    behavior: string;
    address: string | null;
    deliveryZoneLabel: string | null;
    finalDeliveryFeeMinor: number;
  } | null;
  delivery?: {
    state: 'PENDING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'RETURNED' | 'CANCELLED';
    dispatchedAt: string | null;
    settledAt: string | null;
  } | null;
  deliverySettlementDeferred?: boolean;
  payments: readonly AdminOrderPayment[];
  items: readonly AdminOrderItem[];
  statusHistory: readonly AdminOrderStatusEvent[];
  financialEvents: readonly AdminOrderFinancialEvent[];
  inventoryMovements: readonly {
    id: string;
    inventoryItemId: string;
    inventoryItemName?: string;
    unitLabel?: string;
    movementType: string;
    quantityDeltaMicros: number;
    reservedDeltaMicros: number;
    createdAt: string;
  }[];
  auditEvents: readonly {
    id: string;
    actionType: string;
    actorEmployeeId: string | null;
    createdAt: string;
  }[];
};

export type CancelAdminOrderInput = {
  shopId: string;
  orderId: string;
  expectedOperationalRevision: number;
  reasonCodeId: string;
  note: string | null;
  commandId: string;
};

export type RequestAdminRefundInput = {
  shopId: string;
  orderId: string;
  paymentId: string;
  amountMinor: number;
  reasonCodeId: string;
  note: string | null;
  commandId: string;
};

export type ReturnAdminOrderItemsInput = {
  shopId: string;
  orderId: string;
  items: readonly { orderItemId: string; quantity: number }[];
  reasonCodeId: string;
  note: string | null;
  commandId: string;
};

export type AdminOrderCancellationResult =
  | {
      ok: true;
      orderId: string;
      status: 'CANCELLED';
      operationalRevision: number;
      lifecycleCursor?: number;
      replayed: boolean;
    }
  | {
      ok: false;
      code: string;
      canonicalStatus?: AdminOrderStatus;
      canonicalOperationalRevision?: number;
    };

export type AdminOrderFinancialMutationResult =
  | {
      ok: true;
      orderId: string;
      refundId?: string;
      returnId?: string;
      state: 'PENDING_APPROVAL' | 'POSTED';
      approvalRequestId?: string;
      replayed: boolean;
    }
  | { ok: false; code: string };
