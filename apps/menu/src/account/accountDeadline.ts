import { awaitWithAbort } from '../lib/await-with-abort';

export const ACCOUNT_REQUEST_TIMEOUT_MS = 15_000;

/** Bound SDK calls that may also wait for an auth-storage lock. The SDK's
 * transport uses accountFetch below, so stalled network reads abort too. */
export async function accountDeadline<T>(
  operation: Promise<T>,
  timeoutMs = ACCOUNT_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error('The account request timed out. Check your connection and try again.'),
      ),
    timeoutMs,
  );
  try {
    return await awaitWithAbort(operation, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Signal stays attached for body reads after response headers. */
export const accountFetch: typeof fetch = (input, init) => {
  const deadline = AbortSignal.timeout(ACCOUNT_REQUEST_TIMEOUT_MS);
  const external = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = external ? AbortSignal.any([external, deadline]) : deadline;
  return fetch(input, { ...init, signal });
};
