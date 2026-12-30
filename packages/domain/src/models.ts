import type { DeliveryLocation } from './posDeliveryLocation.ts';
import type { IngredientRemoval } from './ingredientRemovals.ts';
import type { RequestedOnlinePaymentIntent } from './onlinePaymentIntent.ts';
import type { BusinessDayId } from './businessDay.ts';
import type {
  AuditEventId,
  CustomerContactId,
  DeliveryZoneId,
  DeviceId,
  ExpenseId,
  InventoryItemId,
  InventoryMovementId,
  ModifierId,
  OrderId,
  OrderItemId,
  OrderTypeId,
  OutboxEventId,
  PaymentId,
  PaymentMethodId,
  ProductId,
  ReconciliationId,
  ShopId,
  WorkerId,
  WorkerSessionId,
} from './ids.ts';
import type { JsonValue } from './json.ts';
import type { ConfiguredReasonFamily, PaymentMethodChannel } from './settings.ts';
import type { MoneyMinor } from './money.ts';
import type { StockQuantityMicros } from './quantity.ts';
import type { InventoryUnitConversionInput } from './inventoryUnits.ts';
import type { Instant } from './time.ts';

export interface Shop {
  readonly id: ShopId;
  readonly name: string;
  readonly active: boolean;
}

export interface Device {
  readonly id: DeviceId;
  readonly shopId: ShopId;
  readonly label: string;
  readonly active: boolean;
}

export interface Worker {
  readonly id: WorkerId;
  readonly shopId: ShopId;
  readonly displayName: string;
  readonly pinHash: string;
  readonly active: boolean;
}

export type WorkerSession =
  | {
      readonly id: WorkerSessionId;
      readonly shopId: ShopId;
      readonly businessDayId: BusinessDayId;
      readonly workerId: WorkerId;
      readonly startedAt: Instant;
      readonly endedAt: null;
    }
  | {
      readonly id: WorkerSessionId;
      readonly shopId: ShopId;
      readonly businessDayId: BusinessDayId;
      readonly workerId: WorkerId;
      readonly startedAt: Instant;
      readonly endedAt: Instant;
    };

export type PaymentLogicType = 'CASH' | 'CARD' | 'DIGITAL' | 'OTHER';

export interface PaymentMethodSnapshot {
  readonly id: PaymentMethodId;
  readonly label: string;
  readonly logicType: PaymentLogicType;
  /** Present for orders created after Admin checkout-rule adoption. */
  readonly channel?: PaymentMethodChannel;
  readonly requiresReference?: boolean;
  readonly manualConfirmationRequired?: boolean;
  readonly refundAllowed?: boolean;
}

export type CashPaymentPart = {
  readonly id: PaymentId;
  readonly method: PaymentMethodSnapshot & { readonly logicType: 'CASH' };
  readonly allocatedMinor: MoneyMinor;
  readonly receivedMinor: MoneyMinor;
  readonly changeMinor: MoneyMinor;
  /** Present on new payments; omitted by legacy persisted snapshots. */
  readonly reference?: string | null;
  /** Present on new payments; omitted by legacy persisted snapshots. */
  readonly manuallyConfirmed?: boolean;
};

export type NonCashPaymentPart = {
  readonly id: PaymentId;
  readonly method: PaymentMethodSnapshot & {
    readonly logicType: Exclude<PaymentLogicType, 'CASH'>;
  };
  readonly allocatedMinor: MoneyMinor;
  readonly receivedMinor: null;
  readonly changeMinor: null;
  /** Present on new payments; omitted by legacy persisted snapshots. */
  readonly reference?: string | null;
  /** Present on new payments; omitted by legacy persisted snapshots. */
  readonly manuallyConfirmed?: boolean;
};

export type PaymentPart = CashPaymentPart | NonCashPaymentPart;

export interface OrderModifierSnapshot {
  readonly modifierId: ModifierId;
  readonly label: string;
  readonly unitPriceMinor: MoneyMinor;
  readonly quantity: number;
}

export interface ComboBeverageSnapshot {
  readonly productId: ProductId;
  readonly label: string;
}

export interface OrderItemSnapshot {
  readonly id: OrderItemId;
  readonly productId: ProductId;
  readonly productName: string;
  readonly unitPriceMinor: MoneyMinor;
  readonly quantity: number;
  readonly modifiers: readonly OrderModifierSnapshot[];
  readonly comboBeverages: readonly ComboBeverageSnapshot[];
  readonly itemNote: string | null;
  readonly removedIngredients?: readonly IngredientRemoval[];
}

export type OrderTypeBehavior = 'TAKE_AWAY' | 'DINE_IN' | 'DELIVERY' | 'OTHER';

interface FulfillmentBase {
  readonly orderTypeId: OrderTypeId;
  readonly orderTypeLabel: string;
}

export type OrderFulfillmentSnapshot =
  | (FulfillmentBase & {
      readonly behavior: Exclude<OrderTypeBehavior, 'DELIVERY'>;
      /** Present for new non-delivery orders when customer phone is required/captured. */
      readonly customerPhone?: string;
      readonly customerName?: string;
      readonly delivery: null;
    })
  | (FulfillmentBase & {
      readonly behavior: 'DELIVERY';
      readonly delivery: {
        readonly customerContactId: CustomerContactId | null;
        readonly customerName: string;
        readonly normalizedPhone: string;
        readonly address: string;
        readonly location?: DeliveryLocation | null;
        readonly zoneId: DeliveryZoneId;
        readonly zoneLabel: string;
        readonly configuredFeeMinor: MoneyMinor;
        readonly finalFeeMinor: MoneyMinor;
      };
    });

export type OrderStatus = 'ACTIVE' | 'DONE' | 'CANCELLED' | 'RETURNED';
export type OrderSource = 'POS' | 'ONLINE';

export interface ReasonCodeSnapshot {
  readonly id: string;
  readonly key: string;
  readonly family: ConfiguredReasonFamily;
  readonly label: string;
  readonly version: number;
  readonly scope: 'BUSINESS' | 'SHOP';
}

/** Backwards-compatible order-specific name retained for existing consumers. */
export type OrderReasonCodeSnapshot = ReasonCodeSnapshot;

export interface OrderCancellationSnapshot {
  readonly at: Instant;
  readonly workerId: WorkerId | null;
  readonly workerName: string;
  /** Present when the canonical transition was authored by TUX Admin rather than Operations. */
  readonly adminEmployeeId?: string;
  readonly foodPrepared: boolean;
  readonly stockRestored: boolean;
  readonly reason: string;
  /** Present for configured future mutations; absent on legacy cancellations. */
  readonly reasonCode?: OrderReasonCodeSnapshot;
  /** Optional operator context; never the reason authority. */
  readonly note?: string;
}

export interface OrderReturnSnapshot {
  readonly at: Instant;
  readonly workerId: WorkerId | null;
  readonly workerName: string;
  /** Present when the canonical transition was authored by TUX Admin rather than Operations. */
  readonly adminEmployeeId?: string;
  readonly reason: string;
  /** Present for configured future mutations; absent on legacy returns. */
  readonly reasonCode?: OrderReasonCodeSnapshot;
  /** Optional operator context; never the reason authority. */
  readonly note?: string;
}

export interface OrderLifecycleSnapshot {
  readonly revision: number;
  /** Local-only namespace after explicit Owner reconciliation; canonical revision remains authoritative. */
  readonly ownerReviewGeneration?: string;
  /** Optional for historical orders. Dispatch preserves ACTIVE until courier settlement. */
  readonly dispatchedAt?: Instant | null;
  readonly readyForPickupAt?: Instant | null;
  readonly doneAt: Instant | null;
  readonly cancellation: OrderCancellationSnapshot | null;
  readonly returned: OrderReturnSnapshot | null;
}

export interface OrderReceiptSnapshot {
  readonly configurationVersion: number;
  readonly shopDisplayName: string;
  readonly address: string | null;
  readonly contactPhone: string | null;
  readonly footer: string | null;
  readonly orderNumberPrefix: string;
}

export interface OrderCheckoutPaymentRuleSnapshot {
  readonly paymentMethodId: PaymentMethodId;
  readonly channel: PaymentMethodChannel;
  readonly deliveryZoneId: DeliveryZoneId | null;
  readonly zoneAllowed: boolean;
}

export interface OrderPromotionRewardSnapshot {
  readonly id: string;
  readonly name: string;
  readonly kind: 'PERCENT' | 'FIXED' | 'FREE_ITEM';
  readonly version: number;
  readonly percentBasisPoints: number | null;
  readonly fixedDiscountMinor: MoneyMinor | null;
  readonly freeProductId: ProductId | null;
  readonly minimumOrderMinor: MoneyMinor;
  readonly channel: 'POS' | 'ONLINE' | 'BOTH';
  /** Present on Plan 5 reward snapshots; omitted by legacy persisted rewards. */
  readonly stackingPolicy?: 'ONE_ORDER_LEVEL' | 'ALLOW_CONFIGURED';
  readonly promotionDiscountMinor: MoneyMinor;
}

export interface OrderLoyaltyRewardSnapshot {
  readonly pointsRedeemed: number;
  readonly redemptionMinorPerPoint: MoneyMinor;
  readonly redemptionValueMinor: MoneyMinor;
}

export interface OrderAppliedRewardSnapshot {
  readonly configurationVersion: number;
  readonly rewardDiscountMinor: MoneyMinor;
  readonly promotion: OrderPromotionRewardSnapshot | null;
  readonly loyalty: OrderLoyaltyRewardSnapshot | null;
}

export interface OrderCheckoutSnapshot {
  readonly configurationVersion: number;
  readonly settingsVersion: number | null;
  readonly channel: OrderSource;
  readonly minimumOrderMinor: MoneyMinor;
  readonly minimumOrderSatisfied: boolean;
  /** Present on new checkout snapshots; omitted by legacy persisted orders. */
  readonly allowDiscountStacking?: boolean;
  /** Present on new checkout snapshots; omitted by legacy persisted orders. */
  readonly allowDeliveryFeeOverride?: boolean;
  readonly serviceChargeBps: number;
  readonly serviceChargeMinor: MoneyMinor;
  readonly taxBps: number;
  readonly taxMinor: MoneyMinor;
  readonly deliveryFeeMinor: MoneyMinor;
  readonly discountMinor: MoneyMinor;
  /** Present on reward-aware snapshots; omitted by legacy orders. */
  readonly manualDiscountMinor?: MoneyMinor;
  /** Present on reward-aware snapshots; omitted by legacy orders. */
  readonly rewardDiscountMinor?: MoneyMinor;
  readonly paymentRules: readonly OrderCheckoutPaymentRuleSnapshot[];
}

export interface OrderSnapshot {
  readonly id: OrderId;
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly displayOrderNo: number;
  readonly posOrderNumber?: number;
  /** Separate immutable customer-facing reference, absent on POS/legacy orders. */
  readonly onlineOrderNumber?: string;
  readonly onlinePaymentIntent?: RequestedOnlinePaymentIntent;
  readonly onlineCustomer?: { readonly name: string; readonly normalizedPhone: string };
  readonly onlinePaymentSettlement?: { readonly settledAt: Instant; readonly workerId: WorkerId };
  /** Immutable configured identity for orders created after receipt settings adoption. */
  readonly displayOrderLabel?: string;
  /** Optional for backwards compatibility with legacy persisted orders. */
  readonly receiptSnapshot?: OrderReceiptSnapshot;
  readonly idempotencyKey: string;
  readonly status: OrderStatus;
  readonly lifecycle?: OrderLifecycleSnapshot;
  readonly source: OrderSource;
  readonly operatorWorkerId: WorkerId;
  readonly operatorName: string;
  readonly createdAt: Instant;
  readonly fulfillment: OrderFulfillmentSnapshot;
  readonly items: readonly OrderItemSnapshot[];
  readonly orderNote: string | null;
  readonly itemsSubtotalMinor: MoneyMinor;
  readonly discountMinor: MoneyMinor;
  readonly deliveryFeeMinor: MoneyMinor;
  /** Optional on legacy orders; all new checkout-policy-aware orders persist these values. */
  readonly serviceChargeMinor?: MoneyMinor;
  readonly taxMinor?: MoneyMinor;
  readonly checkoutSnapshot?: OrderCheckoutSnapshot;
  readonly rewardReservationId?: string | null;
  readonly appliedRewardSnapshot?: OrderAppliedRewardSnapshot | null;
  readonly totalMinor: MoneyMinor;
  readonly payments: readonly PaymentPart[];
}

export type ExpensePaidFrom = 'CASH' | 'OTHER';

export type Expense =
  | {
      readonly id: ExpenseId;
      readonly shopId: ShopId;
      readonly businessDayId: BusinessDayId;
      readonly kind: 'MANUAL';
      readonly description: string;
      readonly amountMinor: MoneyMinor;
      readonly paidFrom: ExpensePaidFrom;
      readonly note: string | null;
      readonly orderId: null;
      readonly createdByWorkerId: WorkerId;
      readonly createdAt: Instant;
    }
  | {
      readonly id: ExpenseId;
      readonly shopId: ShopId;
      readonly businessDayId: BusinessDayId;
      readonly kind: 'DELIVERY_FAILED';
      readonly description: string;
      readonly amountMinor: null;
      readonly paidFrom: null;
      readonly note: string | null;
      readonly orderId: OrderId;
      readonly createdByWorkerId: WorkerId;
      readonly createdAt: Instant;
    };

export type InventoryTrackingMode = 'RECIPE_TRACKED' | 'BULK_MANUAL';

export interface InventoryItem {
  readonly id: InventoryItemId;
  readonly shopId: ShopId;
  readonly name: string;
  readonly unitLabel: string;
  readonly trackingMode: InventoryTrackingMode;
  readonly active: boolean;
  /** Canonical base-unit threshold. Missing means the inventory feed has not supplied it. */
  readonly lowStockThresholdMicros?: number | null;
  /** Optional canonical feed-owned packaging definitions. Old feeds omit this field. */
  readonly unitConversions?: readonly InventoryUnitConversionInput[];
}

export type InventoryMovementType =
  | 'ORDER_RESERVATION'
  | 'ORDER_RESERVATION_RELEASE'
  | 'ORDER_CONSUMPTION'
  | 'ORDER_CONSUMPTION_REVERSAL'
  | 'CANCEL_RESTOCK'
  | 'BULK_UNIT_FINISHED'
  | 'BULK_STOCK_RECEIVED'
  | 'UNDO_BULK_UNIT_FINISHED'
  | 'UNDO_BULK_STOCK_RECEIVED'
  | 'ADMIN_ADJUSTMENT'
  | 'WASTE'
  | 'STOCKTAKE_ADJUSTMENT'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'PURCHASE_RECEIPT'
  | 'PURCHASE_RETURN';

export interface InventoryMovement {
  readonly id: InventoryMovementId;
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId | null;
  readonly itemId: InventoryItemId;
  readonly movementType: InventoryMovementType;
  readonly quantityDeltaMicros: StockQuantityMicros;
  /** Reservation projection delta; absent on legacy persisted movements and treated as zero. */
  readonly reservedDeltaMicros?: StockQuantityMicros;
  readonly idempotencyKey: string;
  readonly workerId: WorkerId | null;
  /** Base-unit weighted cost snapshot in minor currency units when valuation applies. */
  readonly unitCostMinor?: number;
  readonly orderId: OrderId | null;
  readonly createdAt: Instant;
  readonly compensatesMovementId: InventoryMovementId | null;
  /** Local projection metadata only. Immutable event/receipt payloads do not include this. */
  readonly localRejectedAt?: Instant;
}

export interface ReconciliationLine {
  readonly paymentMethod: PaymentMethodSnapshot;
  readonly expectedMinor: MoneyMinor;
  readonly actualMinor: MoneyMinor;
  readonly differenceMinor: MoneyMinor;
  readonly varianceReason: string | null;
  /** Present when a published CASH_VARIANCE reason code was authoritative. */
  readonly varianceReasonCode?: ReasonCodeSnapshot;
}

export interface Reconciliation {
  readonly id: ReconciliationId;
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly createdByWorkerId: WorkerId;
  readonly createdAt: Instant;
  readonly lines: readonly ReconciliationLine[];
}

export type AuditEventType =
  | 'BUSINESS_DAY_STARTED'
  | 'BUSINESS_DAY_CLOSED'
  | 'WORKER_SIGNED_IN'
  | 'WORKER_SIGNED_OUT'
  | 'WORKER_SWITCHED'
  | 'ORDER_PLACED'
  | 'ORDER_READY_FOR_PICKUP'
  | 'ORDER_DISPATCHED'
  | 'ORDER_MARKED_DONE'
  | 'ORDER_DONE_UNDONE'
  | 'ORDER_CANCELLED'
  | 'ORDER_SYNC_CONFLICT'
  | 'DELIVERY_RETURNED'
  | 'EXPENSE_CREATED'
  | 'EXPENSE_EDITED'
  | 'EXPENSE_DELETED'
  | 'INVENTORY_MOVEMENT_RECORDED'
  | 'RECONCILIATION_RECORDED';

export interface AuditEvent {
  readonly id: AuditEventId;
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: AuditEventType;
  readonly workerId: WorkerId | null;
  readonly createdAt: Instant;
  readonly details: JsonValue;
}

export interface OutboxEvent {
  readonly id: OutboxEventId;
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  /**
   * Monotonic causal revision for aggregates whose events depend on predecessors.
   * `null` means the event is an independent fact rather than an ordered lifecycle step.
   */
  readonly aggregateRevision: number | null;
  readonly eventType: string;
  readonly idempotencyKey: string;
  readonly payloadVersion: number;
  readonly payload: JsonValue;
  readonly createdAt: Instant;
  readonly attemptCount: number;
  readonly nextAttemptAt: Instant | null;
  readonly lastError: string | null;
  readonly deliveredAt: Instant | null;
}
