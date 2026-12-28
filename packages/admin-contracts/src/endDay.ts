export type BusinessDayFinanceStatus = 'OPEN' | 'CLOSED';

export type CashierReconciliation = {
  readonly shopId: string;
  readonly businessDayId: string;
  readonly cashierWorkerId: string;
  readonly expectedCashMinor: number;
  readonly actualCashMinor: number;
  readonly varianceMinor: number;
  readonly varianceReason: string | null;
  readonly reviewerEmployeeId: string;
  readonly postedAt: string;
};

export type FinancialEndDaySnapshot = {
  readonly id: string;
  readonly shopId: string;
  readonly businessDayId: string;
  readonly status: 'FINALIZED';
  readonly finalizedAt: string;
  readonly finalizedByEmployeeId: string;
  readonly netSalesMinor: number;
  readonly cogsMinor: number;
  readonly expensesMinor: number;
  readonly estimatedOperatingProfitMinor: number;
  readonly expectedCashMinor: number;
  readonly actualCashMinor: number | null;
  readonly cashVarianceMinor: number | null;
};

export type FinancialAdjustment = {
  readonly id: string;
  readonly snapshotId: string;
  readonly amountMinor: number;
  readonly reason: string;
  readonly createdAt: string;
};

export type XReport = {
  readonly businessDayStatus: BusinessDayFinanceStatus;
  readonly shopId: string;
  readonly businessDayId: string;
  readonly orderCount: number;
  readonly netSalesMinor: number;
  readonly expensesMinor: number;
  readonly cogsMinor: number;
  readonly estimatedOperatingProfitMinor: number;
  readonly expectedCashMinor: number;
  readonly reconciliationGapCount: number;
};

/** Immutable physical counts captured by Operations, distinct from Finance payment totals. */
export type OperationsPhysicalReconciliation = {
  readonly countedAt: string;
  readonly lines: readonly {
    readonly paymentMethodId: string;
    readonly label: string;
    readonly logicType: 'CASH' | 'CARD' | 'DIGITAL' | 'OTHER';
    readonly expectedMinor: number;
    readonly actualMinor: number;
    readonly varianceMinor: number;
    readonly reason: string | null;
  }[];
};

/** Canonical X and immutable Z snapshot payload as produced by the finance RPC. */
export type FinanceDayReport = {
  readonly ok: true;
  readonly reportKind: 'X' | 'Z';
  readonly shopId: string;
  readonly businessDayId: string;
  readonly businessDayStatus: BusinessDayFinanceStatus;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly orderCount: number;
  readonly grossOrderTotalMinor: number;
  readonly discountMinor: number;
  readonly allocatedPaymentsMinor: number;
  readonly netSalesMinor: number;
  readonly postedRefundsMinor: number;
  readonly cashPaymentsMinor: number;
  readonly cashRefundsMinor: number;
  readonly cashSalesNetMinor: number;
  readonly totalExpensesMinor: number;
  readonly manualExpensesMinor: number;
  readonly staffPaymentsMinor: number;
  readonly bankFeesMinor: number;
  readonly cogsMinor: number | null;
  readonly estimatedOperatingProfitMinor: number | null;
  readonly missingInventoryCostCount: number;
  readonly unattributedPaymentCount: number;
  readonly missingCashierReconciliationCount: number;
  readonly paymentBreakdown: Readonly<Record<string, number>>;
  readonly operationsReconciliation?: OperationsPhysicalReconciliation | null;
  readonly cashierReconciliations: readonly {
    readonly cashierWorkerId: string;
    readonly expectedMinor: number;
    readonly actualMinor: number;
    readonly varianceMinor: number;
    readonly reason: string | null;
    readonly postedAt: string;
  }[];
  readonly openingFloatMinor: number;
  readonly cashPayInsMinor: number;
  readonly cashPayOutsMinor: number;
  readonly cashExpensesMinor: number;
  readonly bankDepositsMinor: number;
  readonly transfersOutMinor: number;
  readonly transfersInMinor: number;
  readonly closingCashMinor: number | null;
  readonly closingBankMinor: number | null;
  readonly closingWalletMinor: number | null;
  readonly closingPendingSettlementMinor: number | null;
  readonly closingTrackedFundsMinor: number | null;
  readonly financialFinalized: boolean;
};

export type DailyCloseVariance = {
  readonly count: number;
  readonly shortfallMinor: number;
  readonly surplusMinor: number;
  readonly signedMinor: number;
};

export type DailyCloseMethod = {
  readonly id: string;
  readonly label: string;
  readonly logicType: 'CASH' | 'CARD' | 'DIGITAL' | 'OTHER';
  readonly orderCount: number;
  readonly allocatedMinor: number;
  readonly refundMinor: number;
  readonly netMinor: number;
};

export type DailyCloseLateAdjustment = {
  readonly conflictId: string;
  readonly orderId: string;
  readonly totalMinor: number;
  readonly recordedAt: string;
  readonly ownerEmployeeId: string;
  readonly ownerDisplayName?: string | null;
  readonly orderNo?: number | null;
};

export type DailyCloseLateAdjustmentState =
  | {
      readonly status: 'available';
      readonly totalMinor: number;
      readonly adjustments: readonly DailyCloseLateAdjustment[];
    }
  | { readonly status: 'unavailable' }
  | { readonly status: 'restricted' };

export type DailyCloseDay = {
  readonly businessDayId: string;
  readonly businessDayStatus: BusinessDayFinanceStatus;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly localDate: string;
  readonly orderCount: number;
  readonly paidOrderCount: number;
  readonly grossPaymentsMinor: number;
  readonly postedRefundsMinor: number;
  readonly netSalesMinor: number;
  readonly paymentMethods: readonly DailyCloseMethod[];
  readonly reconciliation: OperationsPhysicalReconciliation | null;
  readonly cashExpectedMinor: number | null;
  readonly cashActualMinor: number | null;
  readonly cashVarianceMinor: number | null;
  readonly financialFinalized: boolean;
  readonly lateOfflineAdjustments?: DailyCloseLateAdjustmentState;
};

export type DailyCloseResponse = {
  readonly ok: true;
  readonly days: readonly DailyCloseDay[];
  readonly startDate: string;
  readonly endDate: string;
  readonly variance: {
    readonly lifetime: DailyCloseVariance;
    readonly selectedRange: DailyCloseVariance;
    readonly week: DailyCloseVariance;
    readonly today: DailyCloseVariance;
  };
  readonly cashVariance: {
    readonly lifetime: DailyCloseVariance;
    readonly selectedRange: DailyCloseVariance;
    readonly week: DailyCloseVariance;
    readonly today: DailyCloseVariance;
  };
};
export type DailyCloseOrdersResponse = {
  readonly ok: true;
  readonly orders: readonly {
    readonly orderId: string;
    readonly orderNo: number;
    readonly displayOrderLabel?: string | null;
    readonly status: string;
    readonly createdAt: string;
    readonly allocatedMinor: number;
    readonly refundMinor: number;
    readonly netMinor: number;
  }[];
  readonly totalCount: number;
};
