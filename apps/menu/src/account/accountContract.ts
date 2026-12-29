import { normalizeEgyptianPhone } from '@tux/domain';
import {
  parseOnlineOrderTrackingV1,
  type OnlineOrderTrackingStatus,
  type OnlineOrderFulfillmentPreferenceV1,
} from '@tux/order-intake-contracts';

export type AccountProfile = { name: string; contactNumber: string };
export type HistoryCursor = { createdAt: string; requestId: string };
export type HistoryStatus = OnlineOrderTrackingStatus;
export type HistoryOrder = {
  requestId?: string;
  orderNumber: string;
  status: HistoryStatus;
  fulfillmentPreference?: OnlineOrderFulfillmentPreferenceV1;
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
  estimatedItemsSubtotalMinor: number;
  items: {
    productName: string;
    quantity: number;
    removedIngredients?: readonly { label: string }[];
  }[];
};
export type HistoryPage = { orders: HistoryOrder[]; nextCursor: HistoryCursor | null };

const statuses = new Set<HistoryStatus>([
  'SUBMITTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RETURNED',
  'REJECTED',
  'CANCELLED',
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function accountConfiguration(env: {
  VITE_MENU_CUSTOMER_AUTH_ENABLED?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}): { url: string; key: string } | null {
  if (env.VITE_MENU_CUSTOMER_AUTH_ENABLED !== 'true') return null;
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  try {
    const url = new URL(env.VITE_SUPABASE_URL?.trim() ?? '');
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      return null;
    // Only public application keys. Never accept service_role/secret keys even
    // when an operator accidentally supplies them in a VITE variable.
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
      const parts = key.split('.');
      if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null;
      const decoded: unknown = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (
        !decoded ||
        typeof decoded !== 'object' ||
        !('role' in decoded) ||
        decoded.role !== 'anon'
      )
        return null;
    }
    return { url: url.origin, key };
  } catch {
    return null;
  }
}

// Google is independently gated and can only redirect to the explicitly configured Menu origin.
export function googleRedirect(
  options: { enabled?: string; origin?: string },
  currentOrigin: string,
): string | null {
  if (options.enabled !== 'true' || !options.origin) return null;
  try {
    const origin = new URL(options.origin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
    if (
      origin.origin !== options.origin ||
      origin.origin !== currentOrigin ||
      origin.hostname.includes('*') ||
      (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:'))
    )
      return null;
    return new URL('/account/google', origin.origin).toString();
  } catch {
    return null;
  }
}

export function validatedProfile(name: string, phone: string): AccountProfile {
  const cleanName = name.trim();
  const normalized = normalizeEgyptianPhone(phone);
  if (!cleanName || cleanName.length > 100)
    throw new Error('Enter your name (up to 100 characters).');
  if (!normalized.valid) throw new Error('Enter a valid Egyptian mobile contact number.');
  return { name: cleanName, contactNumber: normalized.normalizedPhone };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid account response.');
  return value as Record<string, unknown>;
}

export function parseProfile(value: unknown, expectedId: string): AccountProfile | null {
  if (value === null) return null;
  const row = object(value);
  if (
    row.user_id !== expectedId ||
    typeof row.name !== 'string' ||
    typeof row.contact_number !== 'string'
  ) {
    throw new Error('Invalid account profile.');
  }
  return validatedProfile(row.name, row.contact_number);
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
    throw new Error('Invalid history date.');
  return value;
}

export function parseHistory(value: unknown): HistoryPage {
  const data = object(value);
  if (data.schemaVersion !== 1 || !Array.isArray(data.orders) || data.orders.length > 50) {
    throw new Error('Invalid order history.');
  }
  const orders = data.orders.map((value): HistoryOrder => {
    const row = object(value);
    if (
      (row.requestId !== undefined &&
        (typeof row.requestId !== 'string' || !uuidPattern.test(row.requestId))) ||
      typeof row.orderNumber !== 'string' ||
      !/^ON-[1-9][0-9]*$/.test(row.orderNumber) ||
      typeof row.status !== 'string' ||
      !statuses.has(row.status as HistoryStatus) ||
      typeof row.estimatedItemsSubtotalMinor !== 'number' ||
      !Number.isSafeInteger(row.estimatedItemsSubtotalMinor) ||
      row.estimatedItemsSubtotalMinor < 0 ||
      !Array.isArray(row.items)
    )
      throw new Error('Invalid history entry.');
    const items = row.items.map((item) => {
      const i = object(item);
      if (
        typeof i.productName !== 'string' ||
        typeof i.quantity !== 'number' ||
        !Number.isSafeInteger(i.quantity) ||
        i.quantity < 1
      )
        throw new Error('Invalid history item.');
      const removals = i.removedIngredients === undefined ? [] : i.removedIngredients;
      if (!Array.isArray(removals) || removals.length > 12)
        throw new Error('Invalid history item.');
      const removedIngredients = removals.map((value) => {
        const r = object(value);
        if (
          Object.keys(r).length !== 1 ||
          typeof r.label !== 'string' ||
          r.label.length < 1 ||
          r.label.length > 80
        )
          throw new Error('Invalid history item.');
        return { label: r.label };
      });
      return {
        productName: i.productName,
        quantity: i.quantity,
        ...(removedIngredients.length ? { removedIngredients } : {}),
      };
    });
    const tracking = parseOnlineOrderTrackingV1({
      schemaVersion: 1,
      orderNumber: row.orderNumber,
      status: row.status,
      updatedAt: row.updatedAt,
      ...(row.fulfillmentPreference === undefined
        ? {}
        : { fulfillmentPreference: row.fulfillmentPreference }),
      ...(row.rejectionReason === undefined ? {} : { rejectionReason: row.rejectionReason }),
    });
    return {
      ...(typeof row.requestId === 'string' ? { requestId: row.requestId } : {}),
      orderNumber: tracking.orderNumber,
      status: tracking.status,
      ...(tracking.fulfillmentPreference === undefined
        ? {}
        : { fulfillmentPreference: tracking.fulfillmentPreference }),
      ...(tracking.rejectionReason === undefined
        ? {}
        : { rejectionReason: tracking.rejectionReason }),
      createdAt: timestamp(row.createdAt),
      updatedAt: timestamp(row.updatedAt),
      estimatedItemsSubtotalMinor: row.estimatedItemsSubtotalMinor,
      items,
    };
  });
  const cursor = data.nextCursor === null ? null : object(data.nextCursor);
  if (cursor && (typeof cursor.requestId !== 'string' || !uuidPattern.test(cursor.requestId))) {
    throw new Error('Invalid history cursor.');
  }
  return {
    orders,
    nextCursor: cursor
      ? { createdAt: timestamp(cursor.createdAt), requestId: cursor.requestId as string }
      : null,
  };
}
