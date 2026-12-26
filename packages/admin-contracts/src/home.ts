import type { DailyCloseMethod } from './endDay';

/** Single-shop current operating day. Null means not authorized or unknown. */
export type AdminHomeSnapshot = {
  readonly ok: true;
  readonly shopId: string;
  readonly today: string;
  readonly asOf: string;
  readonly day: { id: string; status: 'OPEN' | 'CLOSED'; date: string; startedAt: string } | null;
  readonly netSalesMinor: number | null;
  readonly paidOrderCount: number | null;
  readonly paymentMethods: readonly DailyCloseMethod[] | null;
  readonly activeOrderCount: number | null;
  readonly pendingOnlineCount: number | null;
  readonly lowStockCount: number | null;
  readonly outOfStockCount: number | null;
  readonly staff: readonly { id: string; name: string; startedAt: string }[] | null;
};
