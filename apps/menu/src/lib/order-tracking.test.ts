import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('tracking storage account isolation', () => {
  it('keeps only guest capabilities in durable browser storage and filters current account', async () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    });
    const { rememberTrackedOrder, trackedOrders } = await import('./order-tracking');
    const guest = { orderNumber: 'ON-1', trackingToken: 'a'.repeat(64) };
    const accountA = { orderNumber: 'ON-2', trackingToken: 'b'.repeat(64) };
    const accountB = { orderNumber: 'ON-3', trackingToken: 'c'.repeat(64) };
    expect(rememberTrackedOrder(guest)).toBe(true);
    expect(rememberTrackedOrder(accountA, 'account-a')).toBe(true);
    expect(rememberTrackedOrder(accountB, 'account-b')).toBe(true);
    expect(trackedOrders()).toEqual([guest]);
    expect(trackedOrders('account-a')).toEqual([accountA, guest]);
    expect(trackedOrders('account-b')).toEqual([accountB, guest]);
    expect([...data.values()].join()).not.toContain(accountA.trackingToken);
    expect([...data.values()].join()).not.toContain(accountB.trackingToken);
    vi.resetModules();
    const restarted = await import('./order-tracking');
    expect(restarted.trackedOrders('account-a')).toEqual([guest]);
  });
});

it('reports guest receipt storage failure but keeps confirmed receipt visible in memory', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw new Error('quota exceeded');
    },
  });
  const { rememberTrackedOrder, trackedOrders } = await import('./order-tracking');
  const guest = { orderNumber: 'ON-4', trackingToken: 'd'.repeat(64) };
  expect(rememberTrackedOrder(guest)).toBe(false);
  expect(trackedOrders()).toEqual([guest]);
});
