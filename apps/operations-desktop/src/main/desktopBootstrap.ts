import { parseEntityId, type Shop, type ShopId, type Worker, type WorkerId } from '@tux/domain';
import type { SupabaseDeviceSessionRecord } from '@tux/sync';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function text(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error('Invalid sign-in response.');
  return value.trim();
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid sign-in response.');
  return value as Record<string, unknown>;
}
export function httpsOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid public deployment origin.');
  return url.origin;
}
function cookie(headers: Headers, suffix: string): string {
  const name = `tux_ops_${suffix}`;
  const found = headers.getSetCookie().filter((line) => line.startsWith(`${name}=`));
  if (found.length !== 1) throw new Error('Invalid secure sign-in session.');
  const [value, ...attributes] = found[0]!.split(';');
  if (
    !attributes.some((x) => x.trim().toLowerCase() === 'httponly') ||
    !attributes.some((x) => x.trim().toLowerCase() === 'secure')
  )
    throw new Error('Invalid secure sign-in session.');
  if (
    !attributes.some((x) => x.trim().toLowerCase() === 'path=/api') ||
    !attributes.some((x) => x.trim().toLowerCase() === 'samesite=strict')
  )
    throw new Error('Invalid secure sign-in session.');
  const maxAge = attributes.find((x) => x.trim().toLowerCase().startsWith('max-age='));
  if (
    !maxAge ||
    !/^\d+$/.test(maxAge.trim().split('=')[1] ?? '') ||
    Number(maxAge.trim().split('=')[1]) <= 0
  )
    throw new Error('Invalid secure sign-in session.');
  return text(decodeURIComponent(value!.slice(name.length + 1)));
}
export async function bootstrapDesktopDevice(input: {
  origin: string;
  deviceId: string;
  pin: string;
  fetcher?: typeof fetch;
  nowEpochSeconds?: () => number;
}): Promise<{ session: SupabaseDeviceSessionRecord; shop: Shop; worker: Worker }> {
  const pin = input.pin.trim();
  if (!/^\d{4,12}$/.test(pin)) throw new Error('Enter a valid worker PIN.');
  if (!uuid.test(input.deviceId)) throw new Error('Operations deployment is not configured.');
  const origin = httpsOrigin(input.origin);
  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(`${origin}/api/device-bootstrap`, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        pin,
        deviceId: input.deviceId,
        deviceLabel: 'TUX Operations Desktop',
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Connect to the internet to sign in on this device for the first time.');
  }
  if (response.status === 401) throw new Error('Invalid PIN.');
  if (response.status === 429) throw new Error('Too many PIN attempts. Try again later.');
  if (response.status === 409) throw new Error('This PIN is already assigned to another worker.');
  if (!response.ok) throw new Error('Sign-in is temporarily unavailable. Try again shortly.');
  const body = object(await response.json());
  const shop = object(body['shop']);
  const worker = object(body['worker']);
  const resolvedShopId = text(body['shopId']);
  if (
    body['status'] !== 'READY' ||
    !uuid.test(resolvedShopId) ||
    body['deviceId'] !== input.deviceId ||
    shop['id'] !== resolvedShopId ||
    shop['active'] !== true ||
    worker['shopId'] !== resolvedShopId ||
    worker['active'] !== true ||
    !uuid.test(text(worker['id']))
  )
    throw new Error('Sign-in response does not belong to this restaurant and device.');
  if (
    cookie(response.headers, 'shop') !== resolvedShopId ||
    cookie(response.headers, 'device') !== input.deviceId
  )
    throw new Error('Invalid secure sign-in session.');
  const accessToken = cookie(response.headers, 'access');
  const refreshToken = cookie(response.headers, 'refresh');
  let expiresAt: unknown;
  try {
    expiresAt = object(
      JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')),
    )['exp'];
  } catch {
    throw new Error('Invalid secure sign-in session.');
  }
  if (
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= (input.nowEpochSeconds ?? (() => Math.floor(Date.now() / 1000)))() + 120
  )
    throw new Error('Invalid secure sign-in session.');
  const shopId = parseEntityId<ShopId>(resolvedShopId);
  return {
    session: { shopId, deviceId: input.deviceId, accessToken, refreshToken, expiresAt },
    shop: { id: shopId, name: text(shop['name']), active: true },
    worker: {
      id: parseEntityId<WorkerId>(text(worker['id'])),
      shopId,
      displayName: text(worker['displayName']),
      pinHash: text(worker['pinHash']),
      active: true,
    },
  };
}
