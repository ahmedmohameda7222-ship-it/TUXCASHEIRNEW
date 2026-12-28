import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseAdminRealtimeLease,
  startAdminRealtimeHints,
  type RealtimeHintConnector,
} from './adminRealtimeHints';
const shop = '11111111-1111-4111-8111-111111111111';
const lease = {
  shopId: shop,
  topic: 'tux:admin:hint:' + '1'.repeat(64),
  expiresIn: 120,
  projectUrl: 'https://realtime.example.invalid',
  publishableKey: 'sb_publishable_' + 'p'.repeat(36),
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe('Admin Realtime hints', () => {
  it('only accepts matching private lease and public provider key', () => {
    expect(parseAdminRealtimeLease(lease, shop)).toEqual(lease);
    for (const bad of [
      { ...lease, shopId: 'other' },
      { ...lease, topic: 'tux:shop:' + shop },
      { ...lease, publishableKey: 'sb_secret_xxxxxxxxxxxxxxxxxxxxxxx' },
      { ...lease, expiresIn: 121 },
      { ...lease, projectUrl: 'https://user:pass@example.com' },
    ])
      expect(() => parseAdminRealtimeLease(bad, shop)).toThrow();
  });
  it('wakes on joined hints only, coalesces, rotates, and closes in background', async () => {
    let visible = true;
    const closes = vi.fn(),
      read = vi.fn(async () => lease),
      onHint = vi.fn(),
      onReconnect = vi.fn();
    let events!: Parameters<RealtimeHintConnector>[1];
    const connect = vi.fn<RealtimeHintConnector>((_l, e) => {
      events = e;
      return closes;
    });
    const p = startAdminRealtimeHints({
      shopId: shop,
      available: () => visible,
      readLease: read,
      onHint,
      onReconnect,
      connect,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(connect).toHaveBeenCalledTimes(1);
      events.hint({ kind: 'invalidate' });
      await vi.advanceTimersByTimeAsync(100);
      expect(onHint).not.toHaveBeenCalled();
      events.connected();
      expect(onReconnect).toHaveBeenCalledTimes(1);
      events.hint({ kind: 'invalidate', amount: 1234 });
      await vi.advanceTimersByTimeAsync(100);
      expect(onHint).not.toHaveBeenCalled();
      events.hint({ kind: 'invalidate' });
      events.hint({ kind: 'invalidate' });
      await vi.advanceTimersByTimeAsync(100);
      expect(onHint).toHaveBeenCalledTimes(1);
      const old = events;
      await vi.advanceTimersByTimeAsync(100000);
      expect(closes).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(2);
      old.hint({ kind: 'invalidate' });
      await vi.advanceTimersByTimeAsync(100);
      expect(onHint).toHaveBeenCalledTimes(1);
      visible = false;
      p.pause();
      await vi.advanceTimersByTimeAsync(120000);
      expect(closes).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledTimes(2);
      visible = true;
      p.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(connect).toHaveBeenCalledTimes(3);
    } finally {
      p.stop();
    }
  });
  it('backs off; late lease cannot reopen hidden page and resumes only when visible', async () => {
    let resolve!: (value: unknown) => void;
    let visible = true;
    const read = vi
      .fn<() => Promise<unknown>>(async () => lease)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const connect = vi.fn<RealtimeHintConnector>(() => vi.fn());
    const p = startAdminRealtimeHints({
      shopId: shop,
      available: () => visible,
      readLease: read,
      onHint: vi.fn(),
      onReconnect: vi.fn(),
      connect,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      visible = false;
      p.pause();
      resolve(lease);
      await vi.advanceTimersByTimeAsync(0);
      expect(connect).not.toHaveBeenCalled();
      visible = true;
      p.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(connect).toHaveBeenCalledTimes(1);
      connect.mock.calls[0]![1].failed();
      await vi.advanceTimersByTimeAsync(14999);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      p.stop();
    }
  });
});
