import { describe, expect, it, vi } from 'vitest';
import { waitForReceiptPrint } from './receiptPrintCallback';

describe('receipt printer callback', () => {
  it('returns a truthful unknown status when the driver never calls back', async () => {
    vi.useFakeTimers();
    try {
      let callback: ((success: boolean, reason?: string) => void) | undefined;
      const result = waitForReceiptPrint((done) => {
        callback = done;
      }, 1000);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(result).resolves.toMatchObject({ ok: false, status: 'UNKNOWN' });
      callback?.(true);
      await expect(result).resolves.toMatchObject({ ok: false, status: 'UNKNOWN' });
    } finally {
      vi.useRealTimers();
    }
  });
  it('never waits for the timeout when the driver completes or rejects', async () => {
    await expect(waitForReceiptPrint((done) => done(true), 1000)).resolves.toEqual({ ok: true });
    await expect(
      waitForReceiptPrint((done) => done(false, 'Paper out'), 1000),
    ).resolves.toMatchObject({ ok: false, message: 'Paper out' });
    await expect(
      waitForReceiptPrint(() => {
        throw new Error('driver error');
      }, 1000),
    ).resolves.toMatchObject({ ok: false, message: 'driver error' });
  });
});
