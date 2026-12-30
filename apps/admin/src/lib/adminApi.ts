export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
  ) {
    super(errorCode);
    this.name = 'AdminApiError';
  }
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let pendingWrites = 0;
let sessionEpoch = 0;
const revocationListeners = new Set<() => void>();

/** Ignore delayed responses from a prior session after a new successful sign-in. */
export function advanceAdminSessionEpoch(): void {
  sessionEpoch += 1;
}

export function subscribeAdminSessionRevocation(listener: () => void): () => void {
  revocationListeners.add(listener);
  return () => {
    revocationListeners.delete(listener);
  };
}
export function hasPendingAdminWrites() {
  return pendingWrites > 0;
}

export async function adminFetch<T>(
  path: string,
  init: RequestInit = {},
  csrfToken?: string,
): Promise<T> {
  if (!path.startsWith('/api/admin/')) throw new Error('admin_api_path_required');
  const method = (init.method ?? 'GET').toUpperCase();
  // Admin writes are online-only. Never enqueue a stock, finance or access command.
  if (
    MUTATION_METHODS.has(method) &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === false
  ) {
    throw new TypeError('No internet connection. Reconnect before saving changes.');
  }
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (MUTATION_METHODS.has(method) && csrfToken) {
    headers.set('x-tux-admin-csrf', csrfToken);
  }

  // The background read-only realtime lease is not a business mutation.
  const writes = MUTATION_METHODS.has(method) && path !== '/api/admin/session?realtime=1';
  if (writes) pendingWrites++;
  const requestEpoch = sessionEpoch;
  try {
    const response = await fetch(path, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
    });

    if (path !== '/api/admin/login' && requestEpoch !== sessionEpoch) {
      // Never deliver previous principal results to detached query or
      // mutation callbacks. For a write this is deliberately non-terminal:
      // it may already have committed, so retain its original idempotency ID.
      throw new DOMException('Admin session changed', 'AbortError');
    }

    let payload: unknown = undefined;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        payload = await response.json();
      } catch (error) {
        if (response.ok) throw error;
        // A malformed error body cannot turn an authoritative HTTP 401 into a transient parse failure.
      }
    }
    if (path !== '/api/admin/login' && requestEpoch !== sessionEpoch) {
      // The response body itself may have completed after revocation.
      throw new DOMException('Admin session changed', 'AbortError');
    }
    if (!response.ok) {
      const errorCode =
        typeof payload === 'object' && payload !== null && 'error' in payload
          ? String((payload as { error: unknown }).error)
          : typeof payload === 'object' &&
              payload !== null &&
              'code' in payload &&
              typeof (payload as { code?: unknown }).code === 'string'
            ? (payload as { code: string }).code
            : `admin_request_${response.status}`;
      if (
        response.status === 401 &&
        requestEpoch === sessionEpoch &&
        path !== '/api/admin/login' &&
        !(path === '/api/admin/reauth' && errorCode === 'invalid_pin')
      ) {
        advanceAdminSessionEpoch();
        for (const listener of revocationListeners) listener();
      }
      throw new AdminApiError(response.status, errorCode);
    }
    return payload as T;
  } finally {
    if (writes) pendingWrites--;
  }
}
