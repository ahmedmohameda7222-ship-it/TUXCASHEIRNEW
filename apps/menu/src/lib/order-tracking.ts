import { orderIntakeUrl } from './order-intake';
export interface TrackedOrder {
  orderNumber: string;
  trackingToken: string;
}
export const TRACKABLE_STATUSES = [
  'SUBMITTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'REJECTED',
  'CANCELLED',
] as const;
export type TrackingStatus = (typeof TRACKABLE_STATUSES)[number];
export interface OrderTrackingResult {
  orderNumber: string;
  status: TrackingStatus;
  updatedAt: string;
}
const STORAGE_KEY = 'tux-tracked-orders-v1';
let remembered: TrackedOrder[] = [];
const isTracked = (value: unknown): value is TrackedOrder =>
  !!value &&
  typeof value === 'object' &&
  'orderNumber' in value &&
  typeof value.orderNumber === 'string' &&
  /^ON-[1-9]\d{0,15}$/.test(value.orderNumber) &&
  'trackingToken' in value &&
  typeof value.trackingToken === 'string' &&
  /^[0-9a-f]{64}$/.test(value.trackingToken);
export function trackedOrders(): TrackedOrder[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      const stored = saved.filter(isTracked);
      return [
        ...remembered,
        ...stored.filter(
          (item) => !remembered.some((existing) => existing.trackingToken === item.trackingToken),
        ),
      ].slice(0, 20);
    }
  } catch {
    /* storage can be disabled */
  }
  return [...remembered];
}
export function rememberTrackedOrder(order: TrackedOrder): void {
  if (!isTracked(order)) return;
  remembered = [
    order,
    ...trackedOrders().filter((item) => item.trackingToken !== order.trackingToken),
  ].slice(0, 20);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(remembered));
  } catch {
    /* authoritative order success remains successful */
  }
}
export async function trackOnlineOrder(
  order: TrackedOrder,
  signal?: AbortSignal,
): Promise<OrderTrackingResult> {
  if (!isTracked(order)) throw new Error('tracking_invalid');
  const response = await fetch(orderIntakeUrl(), {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'TRACK_ORDER', trackingToken: order.trackingToken }),
    signal,
  });
  if (!response.ok)
    throw new Error(response.status === 429 ? 'tracking_rate_limited' : 'tracking_unavailable');
  const value: unknown = await response.json();
  if (
    !value ||
    typeof value !== 'object' ||
    !('schemaVersion' in value) ||
    value.schemaVersion !== 1 ||
    !('orderNumber' in value) ||
    value.orderNumber !== order.orderNumber ||
    !('status' in value) ||
    typeof value.status !== 'string' ||
    !TRACKABLE_STATUSES.includes(value.status as TrackingStatus) ||
    !('updatedAt' in value) ||
    typeof value.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.updatedAt))
  )
    throw new Error('tracking_invalid_response');
  return {
    orderNumber: order.orderNumber,
    status: value.status as TrackingStatus,
    updatedAt: value.updatedAt,
  };
}
