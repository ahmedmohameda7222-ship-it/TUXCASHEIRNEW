import { describe, expect, it, vi } from 'vitest';
import { accountDeadline } from './accountDeadline';

describe('account deadline', () => {
  it('ends a permanently stalled SDK promise and ignores its late resolution', async () => {
    vi.useFakeTimers();
    try {
      let resolve!: (value: string) => void;
      const request = new Promise<string>((done) => {
        resolve = done;
      });
      const result = accountDeadline(request, 50);
      const rejected = expect(result).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(50);
      await rejected;
      resolve('old session');
      await expect(accountDeadline(Promise.resolve('fresh'), 50)).resolves.toBe('fresh');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('preserves the caller cancellation through the bounded fetch transport', async () => {
  const { accountFetch } = await import('./accountDeadline');
  const controller = new AbortController();
  const fakeFetch = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  );
  vi.stubGlobal('fetch', fakeFetch);
  try {
    const response = accountFetch('https://account.test/profile', { signal: controller.signal });
    const error = expect(response).rejects.toThrow('account changed');
    controller.abort(new Error('account changed'));
    await error;
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
