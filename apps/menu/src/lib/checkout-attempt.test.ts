import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadPendingCheckoutAttempt,
  persistPendingCheckoutAttempt,
  checkoutAttemptIdentityMatches,
  checkoutGeneration,
  finishDurableCheckout,
  originalCheckoutRequest,
  retirePendingCheckoutAttempt,
  withCheckoutLock,
} from './checkout-attempt';

const attemptId = 'c31242ce-f2e7-4e51-95bd-7b6fc342af41';
const userA = 'a4d456ea-2a83-4d08-9b77-7a30c18eace5';
const userB = 'b69d6e47-bc31-43d1-bc53-83a74c87bb28';
const fingerprint = JSON.stringify({
  schemaVersion: 1,
  shopId: userA,
  customer: { name: 'Guest', phone: '01012345678', address: null },
  fulfillmentPreference: 'PICKUP',
  paymentPreference: 'CASH',
  items: [
    {
      productId: userB,
      quantity: 1,
      addonProductIds: [],
      modifierSelections: [],
      comboBeverageProductId: null,
      note: null,
    },
  ],
  orderNote: null,
});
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
  it('retains the original cart snapshot across retries without extending the identity authority', () => {
    installStore();
    const attempt = {
      fingerprint,
      idempotencyKey: attemptId,
      customerAuthUserId: userA,
      cartSnapshot: '[{"id":"cart-origin","quantity":1}]',
    };
    persistPendingCheckoutAttempt(attempt);
    expect(loadPendingCheckoutAttempt()).toEqual(attempt);
    expect(checkoutAttemptIdentityMatches(loadPendingCheckoutAttempt()!, userB)).toBe(false);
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

describe('checkout recovery under interruption', () => {
  it('restores the original payment and item intent without consulting current menu availability', () => {
    const original = {
      schemaVersion: 1,
      shopId: userA,
      customer: { name: 'Guest', phone: '01012345678', address: null },
      fulfillmentPreference: 'PICKUP',
      paymentPreference: 'MIXED',
      items: [
        {
          productId: userB,
          quantity: 2,
          addonProductIds: [],
          modifierSelections: [],
          comboBeverageProductId: null,
          note: null,
        },
      ],
      orderNote: null,
    };
    const pending = {
      fingerprint: JSON.stringify(original),
      idempotencyKey: attemptId,
      customerAuthUserId: null,
    };
    installStore();
    persistPendingCheckoutAttempt(pending);
    expect(originalCheckoutRequest(loadPendingCheckoutAttempt()!)).toEqual({
      ...original,
      idempotencyKey: attemptId,
    });
  });
  it('marks stale tabs after authoritative retirement and retains the exact UUID while uncertain', () => {
    installStore();
    const tabGeneration = checkoutGeneration();
    const original = { fingerprint, idempotencyKey: attemptId, customerAuthUserId: null };
    persistPendingCheckoutAttempt(original);
    expect(checkoutGeneration()).toBe(tabGeneration);
    expect(loadPendingCheckoutAttempt()?.idempotencyKey).toBe(attemptId);
    const completedGeneration = retirePendingCheckoutAttempt();
    expect(checkoutGeneration()).toBe(completedGeneration);
    expect(checkoutGeneration()).not.toBe(tabGeneration);
    expect(loadPendingCheckoutAttempt()).toBeNull();
  });
  it('refuses another tab while the first sends, then releases the lock', async () => {
    let held = false;
    vi.stubGlobal('navigator', {
      locks: {
        request: async (
          _name: string,
          _options: unknown,
          task: (lock: object | null) => Promise<unknown>,
        ) => {
          if (held) return task(null);
          held = true;
          try {
            return await task({});
          } finally {
            held = false;
          }
        },
      },
    });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = withCheckoutLock(() => gate);
    await expect(withCheckoutLock(async () => 'duplicate')).rejects.toThrow('checkout_lock_busy');
    finish();
    await first;
    await expect(withCheckoutLock(async () => 'next')).resolves.toBe('next');
  });
});

describe('authoritative receipt completion durability', () => {
  const key = 'tux:menu:pending-online-order-attempt:v1';
  const generationKey = 'tux:menu:checkout-generation:v1';
  const attempt = { fingerprint, idempotencyKey: attemptId, customerAuthUserId: userA };
  it('does not rotate generation or discard retry if durable cart clearing fails', () => {
    const map = installStore();
    map.set('tux-cart', '[{"id":"fixture"}]');
    persistPendingCheckoutAttempt(attempt);
    expect(() =>
      finishDurableCheckout(() => {
        throw new Error('injected storage fault');
      }),
    ).toThrow('injected');
    expect(loadPendingCheckoutAttempt()).toEqual(attempt);
    expect(checkoutGeneration()).toBeNull();
    expect(map.get('tux-cart')).toContain('fixture');
  });
  it.each(['generation', 'retirement'])(
    'preserves exact retry if %s fails after durable cart clear',
    (fault) => {
      const map = installStore();
      map.set('tux-cart', '[{"id":"fixture"}]');
      persistPendingCheckoutAttempt(attempt);
      const store = window.localStorage;
      const set = store.setItem.bind(store),
        remove = store.removeItem.bind(store);
      const setFault = vi.spyOn(store, 'setItem').mockImplementation((k, v) => {
        if (fault === 'generation' && k === generationKey)
          throw new Error('injected generation fault');
        set(k, v);
      });
      const removeFault = vi.spyOn(store, 'removeItem').mockImplementation((k) => {
        if (fault === 'retirement' && k === key) throw new Error('injected retirement fault');
        remove(k);
      });
      expect(() => finishDurableCheckout(() => store.setItem('tux-cart', '[]'))).toThrow('fault');
      expect(map.get('tux-cart')).toBe('[]');
      expect(loadPendingCheckoutAttempt()).toEqual(attempt);
      setFault.mockRestore();
      removeFault.mockRestore();
      const generation = finishDurableCheckout(() => store.setItem('tux-cart', '[]'));
      expect(checkoutGeneration()).toBe(generation);
      expect(loadPendingCheckoutAttempt()).toBeNull();
    },
  );
});

describe('corrupted durable checkout journals', () => {
  it.each([
    '{broken-json',
    'null',
    '[]',
    '{"idempotencyKey":"broken"}',
    JSON.stringify({ fingerprint: 'not-json', idempotencyKey: attemptId }),
    JSON.stringify({ fingerprint: '{}', idempotencyKey: attemptId }),
  ])('preserves an unreadable journal and fails closed: %s', (raw) => {
    const storage = installStore();
    const key = 'tux:menu:pending-online-order-attempt:v1';
    storage.set(key, raw);
    expect(() => loadPendingCheckoutAttempt()).toThrow('checkout_journal_invalid');
    expect(storage.get(key)).toBe(raw);
  });
});
