import { parseOnlineOrderTrackingV1 } from '@tux/order-intake-contracts';
import { accountConfiguration } from './accountContract';
import { awaitWithAbort } from '../lib/await-with-abort';
import type { OrderTrackingResult } from '@/lib/order-tracking';

const config = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});
export const isOwnedTrackingNumber = (number: string) => /^ON-[1-9][0-9]{0,15}$/.test(number);
export const isOwnedTrackingRequestId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

export { awaitWithAbort as awaitTrackingAuthority } from '../lib/await-with-abort';

export async function trackOwnedOrder(
  reference: string,
  userId: string,
  getAccessToken: (expectedUserId: string) => Promise<string>,
  signal: AbortSignal,
): Promise<OrderTrackingResult> {
  const byRequest = isOwnedTrackingRequestId(reference);
  if (!config || (!byRequest && !isOwnedTrackingNumber(reference)))
    throw new Error('tracking_access_denied');
  let token: string;
  try {
    token = await awaitWithAbort(getAccessToken(userId), signal);
  } catch {
    signal.throwIfAborted();
    throw new Error('tracking_access_denied');
  }
  signal.throwIfAborted();
  const response = await fetch(
    config.url + '/rest/v1/rpc/read_tux_menu_customer_order_tracking_' + (byRequest ? 'v2' : 'v1'),
    {
      method: 'POST',
      headers: {
        apikey: config.key,
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify(byRequest ? { p_request_id: reference } : { p_order_number: reference }),
      signal,
    },
  );
  if (response.status === 401 || response.status === 403) throw new Error('tracking_access_denied');
  if (!response.ok)
    throw new Error(response.status === 429 ? 'tracking_rate_limited' : 'tracking_unavailable');
  const raw: unknown = await response.json();
  if (raw === null) throw new Error('tracking_access_denied');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('tracking_access_denied');
  const { requestId, createdAt, ...projection } = raw as Record<string, unknown>;
  if (
    byRequest &&
    (requestId !== reference ||
      typeof createdAt !== 'string' ||
      !Number.isFinite(Date.parse(createdAt)))
  )
    throw new Error('tracking_access_denied');
  if (!byRequest && (requestId !== undefined || createdAt !== undefined))
    throw new Error('tracking_access_denied');
  const status = parseOnlineOrderTrackingV1(projection);
  if (!byRequest && status.orderNumber !== reference) throw new Error('tracking_access_denied');
  // If a second tab switched accounts while the read was in flight, never
  // reveal the response under the new account.
  try {
    await awaitWithAbort(getAccessToken(userId), signal);
  } catch {
    signal.throwIfAborted();
    throw new Error('tracking_access_denied');
  }
  signal.throwIfAborted();
  return {
    ...status,
    ...(byRequest ? { requestId: reference, createdAt: createdAt as string } : {}),
  };
}
