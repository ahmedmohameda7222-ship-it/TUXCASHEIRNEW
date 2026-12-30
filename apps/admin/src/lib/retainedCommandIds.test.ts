import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRetainedCommandIds,
  isPendingApprovalResult,
  migrateLegacyRetainedCommandIds,
} from './retainedCommandIds';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('retained Admin command IDs', () => {
  it('isolates durable pending intents between authenticated employees', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const ids = ['command-a', 'command-b', 'command-c'];
    const createId = () => ids.shift() ?? 'unexpected-command';
    const intent = { shopId: 'shop-1', quantity: 3 };

    const employeeA = createRetainedCommandIds('employee-a', createId);
    expect(employeeA.forIntent('inventory.adjust', intent)).toBe('command-a');

    const employeeB = createRetainedCommandIds('employee-b', createId);
    expect(employeeB.forIntent('inventory.adjust', intent)).toBe('command-b');

    const employeeAReload = createRetainedCommandIds('employee-a', createId);
    expect(employeeAReload.forIntent('inventory.adjust', intent)).toBe('command-a');
  });

  it('migrates existing sensitive pending intents without changing their command IDs', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const intent = { name: 'Private Supplier', phone: '01012345678' };
    const legacy =
      'tux.admin.pending-command.v1:' +
      encodeURIComponent(
        'employee-a\u0000supplier.update\u0000{"name":"Private Supplier","phone":"01012345678"}',
      );
    storage.setItem(legacy, 'legacy-pending-id');
    migrateLegacyRetainedCommandIds();
    expect(storage.getItem(legacy)).toBeNull();
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    expect(JSON.stringify(keys)).not.toContain('Private');
    expect(JSON.stringify(keys)).not.toContain('01012345678');
    const ids = createRetainedCommandIds('employee-a', () => 'unexpected');
    expect(ids.forIntent('supplier.update', intent)).toBe('legacy-pending-id');
    ids.complete('supplier.update', intent);
    expect(storage.length).toBe(0);
  });

  it('never persists raw contact details of new unresolved commands', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const ids = createRetainedCommandIds('owner', () => 'new-command');
    ids.forIntent('supplier.update', { name: 'Private Name', phone: '01012345678' });
    const key = storage.key(0)!;
    expect(key).toMatch(/^tux\.admin\.pending-command\.v2:[0-9a-f]{64}$/);
    expect(storage.getItem(key)).not.toContain('01012345678');
  });

  it('compacts expired metadata without allowing replay to become a duplicate command', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const intent = { amountMinor: 2500 };
      createRetainedCommandIds('owner', () => 'pending-id').forIntent('finance.adjust', intent);
      const key = storage.key(0)!;
      expect(storage.getItem(key)).toContain('expiresAt');
      now.mockReturnValue(31 * 86400 * 1000);
      expect(
        createRetainedCommandIds('owner', () => 'new-id').forIntent('finance.adjust', intent),
      ).toBe('pending-id');
      expect(storage.getItem(key)).toBe('pending-id');
    } finally {
      now.mockRestore();
    }
  });

  it('does not silently replay a conflicting uncertain command from a stale browser tab', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const ids = createRetainedCommandIds('owner', () => 'opaque-command');
    const intent = { amountMinor: 2500 };
    ids.forIntent('finance.adjust', intent);
    const legacy =
      'tux.admin.pending-command.v1:' +
      encodeURIComponent('owner\u0000finance.adjust\u0000{"amountMinor":2500}');
    storage.setItem(legacy, 'legacy-command');
    migrateLegacyRetainedCommandIds();
    expect(storage.getItem(legacy)).toBeNull();
    expect(() => ids.forIntent('finance.adjust', intent)).toThrow(
      'retained_command_identity_conflict',
    );
  });

  it('never retries an in-memory uncertain write with a different durable ID', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const intent = { amountMinor: 1000 };
    const ids = createRetainedCommandIds('owner', () => 'original-id');
    expect(ids.forIntent('finance.adjust', intent)).toBe('original-id');
    const key = storage.key(0)!;
    storage.setItem(key, 'concurrent-id');
    expect(() => ids.forIntent('finance.adjust', intent)).toThrow(
      'retained_command_identity_conflict',
    );
    expect(storage.getItem(key)).toContain('original-id');
    expect(storage.getItem(key)).toContain('concurrent-id');
    ids.complete('finance.adjust', intent);
    expect(storage.getItem(key)).toContain('concurrent-id');
  });

  it('survives a hook/page lifetime until an authoritative terminal response clears the intent', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const ids = ['command-1', 'command-2', 'command-3'];
    const createId = () => ids.shift() ?? 'unexpected-command';

    const firstLifetime = createRetainedCommandIds('employee-a', createId);
    expect(firstLifetime.forIntent('inventory.adjust', { shopId: 'shop-1', quantity: 3 })).toBe(
      'command-1',
    );

    const reloadedLifetime = createRetainedCommandIds('employee-a', createId);
    expect(reloadedLifetime.forIntent('inventory.adjust', { quantity: 3, shopId: 'shop-1' })).toBe(
      'command-1',
    );

    reloadedLifetime.complete('inventory.adjust', { shopId: 'shop-1', quantity: 3 });

    const nextIntentLifetime = createRetainedCommandIds('employee-a', createId);
    expect(
      nextIntentLifetime.forIntent('inventory.adjust', { shopId: 'shop-1', quantity: 3 }),
    ).toBe('command-2');
  });

  it('classifies pending approval as non-terminal so retries keep the same command identity', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const ids = createRetainedCommandIds('employee-a', () => 'command-pending');
    const intent = { shopId: 'shop-1', orderId: 'order-1', amountMinor: 2500 };

    expect(isPendingApprovalResult({ ok: true, state: 'PENDING_APPROVAL' })).toBe(true);
    expect(isPendingApprovalResult({ ok: true, state: 'POSTED' })).toBe(false);
    expect(isPendingApprovalResult({ ok: false, code: 'permission_forbidden' })).toBe(false);

    const first = ids.forIntent('order.refund', intent);
    if (!isPendingApprovalResult({ ok: true, state: 'PENDING_APPROVAL' })) {
      ids.complete('order.refund', intent);
    }
    const retry = createRetainedCommandIds('employee-a', () => 'unexpected-command').forIntent(
      'order.refund',
      intent,
    );

    expect(first).toBe('command-pending');
    expect(retry).toBe('command-pending');
  });
});
