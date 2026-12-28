import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadPendingCheckoutAttempt,
  persistPendingCheckoutAttempt,
  checkoutAttemptIdentityMatches,
} from './checkout-attempt';

const attemptId = 'c31242ce-f2e7-4e51-95bd-7b6fc342af41';
const userA = 'a4d456ea-2a83-4d08-9b77-7a30c18eace5';
const userB = 'b69d6e47-bc31-43d1-bc53-83a74c87bb28';
const fingerprint = '{"sameOrder":true}';
function installStore(initial?: unknown) {
  const map = new Map<string, string>();
  if (initial !== undefined)
    map.set('tux:menu:pending-online-order-attempt:v1', JSON.stringify(initial));
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value),
      removeItem: (key: string) => map.delete(key),
    },
  });
  return map;
}
afterEach(() => vi.unstubAllGlobals());

describe('checkout retry identity', () => {
  it('migrates a legacy attempt as guest, never silently enriching it with a signed-in identity', () => {
    installStore({ fingerprint, idempotencyKey: attemptId });
    const pending = loadPendingCheckoutAttempt()!;
    expect(pending.customerAuthUserId).toBeNull();
    expect(checkoutAttemptIdentityMatches(pending, null)).toBe(true);
    expect(checkoutAttemptIdentityMatches(pending, userA)).toBe(false);
  });
  it('persists and restores only the verified account ID, never a token', () => {
    const map = installStore();
    const attempt = {
      fingerprint,
      idempotencyKey: attemptId,
      customerAuthUserId: userA,
      accessToken: 'must-not-persist',
    };
    persistPendingCheckoutAttempt(attempt);
    expect([...map.values()][0]).not.toContain('must-not-persist');
    const pending = loadPendingCheckoutAttempt()!;
    expect(pending.customerAuthUserId).toBe(userA);
    expect(checkoutAttemptIdentityMatches(pending, userA)).toBe(true);
    expect(checkoutAttemptIdentityMatches(pending, userB)).toBe(false);
    expect(checkoutAttemptIdentityMatches(pending, null)).toBe(false);
  });
  it('fails closed without clearing a valid idempotency key if the identity binding is corrupted', () => {
    const map = installStore({ fingerprint, idempotencyKey: attemptId, customerAuthUserId: 42 });
    const pending = loadPendingCheckoutAttempt()!;
    expect(pending.idempotencyKey).toBe(attemptId);
    expect(checkoutAttemptIdentityMatches(pending, null)).toBe(false);
    expect(checkoutAttemptIdentityMatches(pending, userA)).toBe(false);
    expect(map.size).toBe(1);
  });
});
