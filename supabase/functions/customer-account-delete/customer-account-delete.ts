export interface VerifiedDeletionIdentity {
  userId: string;
  sessionId: string;
  method: string;
}
interface Result {
  status: string;
}
export interface CustomerDeletionStore {
  verify(token: string): Promise<VerifiedDeletionIdentity | null>;
  prepare(userId: string, sessionId: string, digest: string): Promise<Result>;
  complete(userId: string, sessionId: string, digest: string, method: string): Promise<Result>;
  status(digest: string): Promise<Result>;
}
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
// Invoke only after the actual Auth server verified the exact bearer. The JWT
// is not a trusted identity source by itself; getUser supplies the authority.
export function deletionIdentityFromVerifiedToken(
  token: string,
  userId: string,
  providers: unknown,
): VerifiedDeletionIdentity | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !uuid(userId)) return null;
    const encoded = parts[1]!.replaceAll('-', '+').replaceAll('_', '/');
    const claims = JSON.parse(atob(encoded)) as {
      sub?: unknown;
      session_id?: unknown;
      amr?: unknown;
    };
    if (claims.sub !== userId || !uuid(claims.session_id) || !Array.isArray(claims.amr))
      return null;
    const methods = claims.amr.map((v: unknown) =>
      typeof v === 'object' && v !== null && 'method' in v ? v.method : null,
    );
    const method = methods.includes('password')
      ? 'password'
      : methods.includes('oauth') && Array.isArray(providers) && providers.includes('google')
        ? 'oauth'
        : 'other';
    return { userId, sessionId: claims.session_id, method };
  } catch {
    return null;
  }
}
const MAX_DELETION_BODY_BYTES = 2048;
async function readDeletionBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_DELETION_BODY_BYTES) {
    void request.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const buffer = new Uint8Array(MAX_DELETION_BODY_BYTES);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_DELETION_BODY_BYTES - length) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function handleCustomerAccountDeletion(
  request: Request,
  store: CustomerDeletionStore,
  allowedOrigin: string,
): Promise<Response> {
  const origin = request.headers.get('origin');
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'Origin',
  });
  if (origin === allowedOrigin) {
    headers.set('access-control-allow-origin', allowedOrigin);
    headers.set('access-control-allow-methods', 'POST, OPTIONS');
    headers.set(
      'access-control-allow-headers',
      'authorization, apikey, content-type, x-client-info',
    );
  }
  const json = (status: number, body: unknown) => Response.json(body, { status, headers });
  if (origin !== null && origin !== allowedOrigin) return json(403, { status: 'FORBIDDEN' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return json(405, { status: 'METHOD_NOT_ALLOWED' });
  let body: unknown;
  try {
    const raw = await readDeletionBody(request);
    if (raw === null) return json(400, { status: 'INVALID_REQUEST' });
    body = JSON.parse(raw);
  } catch {
    return json(400, { status: 'INVALID_REQUEST' });
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !('action' in body) ||
    !('proof' in body) ||
    typeof body.proof !== 'string' ||
    !/^[0-9a-f]{64}$/.test(body.proof) ||
    typeof body.action !== 'string' ||
    !['prepare', 'complete', 'status'].includes(body.action)
  )
    return json(400, { status: 'INVALID_REQUEST' });
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.proof))),
    (v) => v.toString(16).padStart(2, '0'),
  ).join('');
  try {
    if (body.action === 'status') {
      const result = await store.status(digest);
      return json(200, { status: result.status === 'DELETED' ? 'DELETED' : 'UNKNOWN' });
    }
    const token = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token) return json(401, { status: 'AUTH_REQUIRED' });
    const identity = await store.verify(token);
    if (!identity) return json(401, { status: 'AUTH_REQUIRED' });
    if (body.action === 'prepare') {
      const result = await store.prepare(identity.userId, identity.sessionId, digest);
      if (result.status === 'PREPARED') return json(200, { status: 'PREPARED' });
      if (result.status === 'RATE_LIMITED') return json(429, { status: 'RATE_LIMITED' });
      return json(503, { status: 'UNAVAILABLE' });
    }
    if (identity.method !== 'password' && identity.method !== 'oauth')
      return json(403, { status: 'FRESH_AUTH_REQUIRED' });
    const result = await store.complete(
      identity.userId,
      identity.sessionId,
      digest,
      identity.method,
    );
    if (result.status === 'DELETED') return json(200, { status: 'DELETED' });
    if (result.status === 'ORDER_IN_PROGRESS') return json(409, { status: 'ORDER_IN_PROGRESS' });
    return json(503, { status: 'UNAVAILABLE' });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501')
      return json(403, { status: 'FORBIDDEN' });
    return json(503, { status: 'UNAVAILABLE' });
  }
}
