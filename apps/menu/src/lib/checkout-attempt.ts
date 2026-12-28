export interface PendingCheckoutAttempt {
  readonly fingerprint: string;
  readonly idempotencyKey: string;
  readonly customerAuthUserId: string | null;
  readonly identityBindingInvalid?: true;
}

const STORAGE_KEY = 'tux:menu:pending-online-order-attempt:v1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function browserStorage(): Storage {
  if (typeof window === 'undefined') throw new Error('checkout_attempt_storage_unavailable');
  return window.localStorage;
}

export function loadPendingCheckoutAttempt(): PendingCheckoutAttempt | null {
  try {
    const value = browserStorage().getItem(STORAGE_KEY);
    if (value === null) return null;
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      clearPendingCheckoutAttempt();
      return null;
    }
    const source = parsed as Record<string, unknown>;
    if (
      typeof source.fingerprint !== 'string' ||
      source.fingerprint.length === 0 ||
      typeof source.idempotencyKey !== 'string' ||
      !UUID_PATTERN.test(source.idempotencyKey)
    ) {
      clearPendingCheckoutAttempt();
      return null;
    }
    // Pre-account checkout attempts were always guest requests. Missing identity is therefore
    // explicitly guest, not the current signed-in user. Malformed binding must fail closed.
    const binding = source.customerAuthUserId;
    const base = { fingerprint: source.fingerprint, idempotencyKey: source.idempotencyKey };
    if (binding === undefined || binding === null) return { ...base, customerAuthUserId: null };
    if (typeof binding === 'string' && UUID_PATTERN.test(binding)) {
      return { ...base, customerAuthUserId: binding };
    }
    return { ...base, customerAuthUserId: null, identityBindingInvalid: true };
  } catch {
    return null;
  }
}

export function persistPendingCheckoutAttempt(attempt: PendingCheckoutAttempt): void {
  if (
    attempt.identityBindingInvalid ||
    (attempt.customerAuthUserId !== null && !UUID_PATTERN.test(attempt.customerAuthUserId))
  ) {
    throw new Error('checkout_attempt_invalid_identity');
  }
  // Write an explicit allowlist to ensure bearer credentials cannot leak into retry storage.
  browserStorage().setItem(
    STORAGE_KEY,
    JSON.stringify({
      fingerprint: attempt.fingerprint,
      idempotencyKey: attempt.idempotencyKey,
      customerAuthUserId: attempt.customerAuthUserId,
    }),
  );
}

export function checkoutAttemptIdentityMatches(
  attempt: PendingCheckoutAttempt,
  customerAuthUserId: string | null,
): boolean {
  return !attempt.identityBindingInvalid && attempt.customerAuthUserId === customerAuthUserId;
}

export function clearPendingCheckoutAttempt(): void {
  try {
    browserStorage().removeItem(STORAGE_KEY);
  } catch {
    /* best effort */
  }
}
