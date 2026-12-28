// Canonical read-only owner report response shared by screen and PDF.
export const SIMPLE_REPORT_AREAS = [
  'sales',
  'products',
  'profit',
  'inventory-consumption',
] as const;
export type SimpleReportArea = (typeof SIMPLE_REPORT_AREAS)[number];
export type SimpleReportRange = {
  readonly shopId: string;
  readonly fromDate: string;
  readonly toDate: string;
};
export type SalesGroup = {
  readonly key: string;
  readonly label: string;
  readonly netSalesMinor: number;
  readonly paidOrderCount: number;
};
export type SimpleSalesReport = SimpleReportRange & {
  readonly ok: true;
  readonly area: 'sales';
  readonly netSalesMinor: number;
  readonly paidOrderCount: number;
  readonly totalOrderCount: number;
  readonly averageOrderMinor: number | null;
  readonly daily: readonly SalesGroup[];
  readonly hourly: readonly SalesGroup[];
  readonly fulfillment: readonly SalesGroup[];
  readonly sources: readonly SalesGroup[];
};
export type SimpleProductRow = {
  readonly productId: string;
  readonly name: string;
  readonly category: string | null;
  readonly unitsSold: number;
  readonly revenueMinor: number;
};
export type SimpleProductsReport = SimpleReportRange & {
  readonly ok: true;
  readonly area: 'products';
  readonly revenueMinor: number;
  readonly unitsSold: number;
  readonly rows: readonly SimpleProductRow[];
};
export type SimpleProfitReport = SimpleReportRange & {
  readonly ok: true;
  readonly area: 'profit';
  readonly netSalesMinor: number;
  readonly cogsMinor: number | null;
  readonly grossProfitMinor: number | null;
  readonly salariesPaidMinor: number;
  readonly wasteCostMinor: number | null;
  readonly otherExpensesMinor: number;
  readonly operatingProfitMinor: number | null;
  readonly missingCostCount: number;
  readonly expenseBreakdown: readonly { readonly label: string; readonly amountMinor: number }[];
};
export type SimpleInventoryRow = {
  readonly inventoryItemId: string;
  readonly name: string;
  readonly unit: string;
  readonly usedMicros: number;
  readonly consumedCostMinor: number | null;
  readonly purchasedMicros: number;
  readonly purchaseValueMinor: number;
  readonly wasteMicros: number;
  readonly wasteCostMinor: number | null;
  readonly previousPriceMinor: number | null;
  readonly latestPriceMinor: number | null;
};
export type SimpleInventoryReport = SimpleReportRange & {
  readonly ok: true;
  readonly area: 'inventory-consumption';
  readonly consumedCostMinor: number | null;
  readonly purchaseValueMinor: number;
  readonly wasteCostMinor: number | null;
  readonly rows: readonly SimpleInventoryRow[];
  readonly missingCostCount: number;
};
export type SimpleReportResponse =
  SimpleSalesReport | SimpleProductsReport | SimpleProfitReport | SimpleInventoryReport;
export type SimpleSalesOrderRow = {
  readonly orderId: string;
  readonly orderNo: number;
  readonly displayOrderLabel?: string | null;
  readonly occurredAt: string;
  readonly netMinor: number;
  readonly status: string;
};
export type SimpleSalesOrders = {
  readonly ok: true;
  readonly totalCount: number;
  readonly orders: readonly SimpleSalesOrderRow[];
};
