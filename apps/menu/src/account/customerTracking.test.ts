import { describe, expect, it } from 'vitest';
import { awaitTrackingAuthority, isOwnedTrackingNumber } from './customerTracking';

describe('owned order tracking authority timeout', () => {
  it('aborts a hung session lookup without waiting, even if it later resolves', async () => {
    const controller = new AbortController();
    let finish!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const bounded = awaitTrackingAuthority(pending, controller.signal);
    controller.abort();
    await expect(bounded).rejects.toMatchObject({ name: 'AbortError' });
    finish('late stale token');
  });
  it('does not convert successful auth to an error and rejects malformed order references', async () => {
    await expect(
      awaitTrackingAuthority(Promise.resolve('token'), new AbortController().signal),
    ).resolves.toBe('token');
    expect(isOwnedTrackingNumber('ON-1')).toBe(true);
    expect(isOwnedTrackingNumber('ON-01')).toBe(false);
    expect(isOwnedTrackingNumber('ON-1?token=secret')).toBe(false);
  });
});
