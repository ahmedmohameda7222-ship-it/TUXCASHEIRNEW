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
  try {
    const response = await fetch(path, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
    });

    let payload: unknown = undefined;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) payload = await response.json();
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
      throw new AdminApiError(response.status, errorCode);
    }
    return payload as T;
  } finally {
    if (writes) pendingWrites--;
  }
}
