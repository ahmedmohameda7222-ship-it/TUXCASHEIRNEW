import { parseOnlineOrderRequestV1, type OnlineOrderRequestV1 } from '@tux/order-intake-contracts';

export interface PendingCheckoutAttempt {
  readonly fingerprint: string;
  readonly idempotencyKey: string;
  readonly customerAuthUserId: string | null;
  readonly identityBindingInvalid?: true;
  readonly cartSnapshot?: string;
}

const STORAGE_KEY = 'tux:menu:pending-online-order-attempt:v1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function browserStorage(): Storage {
  if (typeof window === 'undefined') throw new Error('checkout_attempt_storage_unavailable');
  return window.localStorage;
}

/** Product editing must not discard an existing or unreadable checkout journal. */
export function hasPendingCheckoutJournal(): boolean {
  return browserStorage().getItem(STORAGE_KEY) !== null;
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
    const base = {
      fingerprint: source.fingerprint,
      idempotencyKey: source.idempotencyKey,
      ...(typeof source.cartSnapshot === 'string' && source.cartSnapshot.length <= 1000000
        ? { cartSnapshot: source.cartSnapshot }
        : {}),
    };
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
      ...(attempt.cartSnapshot !== undefined ? { cartSnapshot: attempt.cartSnapshot } : {}),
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

const GENERATION_KEY = 'tux:menu:checkout-generation:v1';
const LOCK_NAME = 'tux-menu-checkout-v1';

// Serialize the read/claim/send/receipt transaction across same-origin tabs.
// Never emulate a mutex with localStorage: read/write pairs are not atomic.
export async function withCheckoutLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) throw new Error('checkout_lock_unavailable');
  return locks.request(LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, (lock) => {
    if (!lock) throw new Error('checkout_lock_busy');
    return task();
  });
}

export function checkoutGeneration(): string | null {
  return browserStorage().getItem(GENERATION_KEY);
}

export function retirePendingCheckoutAttempt(): string {
  const generation = crypto.randomUUID();
  // Write the generation BEFORE removing pending intent: an interrupted write
  // is fail-closed and another tab cannot accidentally start a new order.
  browserStorage().setItem(GENERATION_KEY, generation);
  browserStorage().removeItem(STORAGE_KEY);
  return generation;
}

/** Retire an accepted/reset checkout only after its original cart is cleared or
 * a newer cart is explicitly preserved. If either local write fails, keep the
 * original retry intent. The caller must hold the checkout lock. */
export function finishDurableCheckout(clearPersistedCart: () => void): string {
  clearPersistedCart();
  return retirePendingCheckoutAttempt();
}

export function originalCheckoutRequest(attempt: PendingCheckoutAttempt): OnlineOrderRequestV1 {
  const value: unknown = JSON.parse(attempt.fingerprint);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('checkout_attempt_invalid_request');
  // Parse all fields through the same authoritative contract as fresh checkout.
  return parseOnlineOrderRequestV1({ ...value, idempotencyKey: attempt.idempotencyKey });
}
