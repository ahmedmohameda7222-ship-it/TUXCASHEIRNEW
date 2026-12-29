import {
  parseOnlineOrderTrackingV1,
  type OnlineOrderTrackingStatus,
  type OnlineOrderFulfillmentPreferenceV1,
} from '@tux/order-intake-contracts';
import { orderIntakeUrl } from './order-intake';
export interface TrackedOrder {
  orderNumber: string;
  trackingToken: string;
  requestId?: string;
  rememberedAt?: string;
}
export const TRACKABLE_STATUSES = [
  'SUBMITTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RETURNED',
  'REJECTED',
  'CANCELLED',
] as const;
export type TrackingStatus = OnlineOrderTrackingStatus;
export interface OrderTrackingResult {
  orderNumber: string;
  requestId?: string;
  createdAt?: string;
  status: TrackingStatus;
  updatedAt: string;
  rejectionReason?: string | null;
  fulfillmentPreference?: OnlineOrderFulfillmentPreferenceV1;
}
const STORAGE_KEY = 'tux-tracked-orders-v1';
let remembered: TrackedOrder[] = [];
let accountRemembered: { customerAuthUserId: string; order: TrackedOrder }[] = [];
const isTracked = (value: unknown): value is TrackedOrder =>
  !!value &&
  typeof value === 'object' &&
  'orderNumber' in value &&
  typeof value.orderNumber === 'string' &&
  /^ON-[1-9]\d{0,15}$/.test(value.orderNumber) &&
  'trackingToken' in value &&
  typeof value.trackingToken === 'string' &&
  /^[0-9a-f]{64}$/.test(value.trackingToken) &&
  (!('requestId' in value) ||
    (typeof value.requestId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.requestId))) &&
  (!('rememberedAt' in value) ||
    (typeof value.rememberedAt === 'string' && Number.isFinite(Date.parse(value.rememberedAt))));
function guestTrackedOrders(): TrackedOrder[] {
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
export function forgetAccountTrackedOrders(subject: string): void {
  accountRemembered = accountRemembered.filter((entry) => entry.customerAuthUserId !== subject);
}
export function trackedOrders(customerAuthUserId: string | null = null): TrackedOrder[] {
  const guest = guestTrackedOrders();
  if (customerAuthUserId === null) return guest;
  return [
    ...accountRemembered
      .filter((entry) => entry.customerAuthUserId === customerAuthUserId)
      .map((entry) => entry.order),
    ...guest,
  ].slice(0, 20);
}
export function isAccountTrackedOrder(customerAuthUserId: string, trackingToken: string): boolean {
  return accountRemembered.some(
    (entry) =>
      entry.customerAuthUserId === customerAuthUserId &&
      entry.order.trackingToken === trackingToken,
  );
}

export function rememberTrackedOrder(
  order: TrackedOrder,
  customerAuthUserId: string | null = null,
): boolean {
  if (!isTracked(order)) return false;
  // Account history is owner-authorized on the server. Keep immediate tracking
  // capabilities in memory only, never on a shared browser's guest list.
  if (customerAuthUserId !== null) {
    accountRemembered = [
      { customerAuthUserId, order },
      ...accountRemembered.filter((entry) => entry.order.trackingToken !== order.trackingToken),
    ].slice(0, 20);
    // Account receipt/history is persisted by the authenticated server; never
    // persist the tracking capability in shared-browser guest storage.
    return true;
  }
  remembered = [
    order,
    ...trackedOrders().filter((item) => item.trackingToken !== order.trackingToken),
  ].slice(0, 20);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(remembered));
    return true;
  } catch {
    // Keep authoritative receipt in memory, but do not retire retry evidence.
    return false;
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
  try {
    const parsed = parseOnlineOrderTrackingV1(value);
    if (parsed.orderNumber !== order.orderNumber) throw new Error('tracking_invalid_response');
    return {
      orderNumber: parsed.orderNumber,
      status: parsed.status,
      updatedAt: parsed.updatedAt,
      ...(parsed.rejectionReason === undefined ? {} : { rejectionReason: parsed.rejectionReason }),
      ...(parsed.fulfillmentPreference === undefined
        ? {}
        : { fulfillmentPreference: parsed.fulfillmentPreference }),
    };
  } catch {
    throw new Error('tracking_invalid_response');
  }
}
