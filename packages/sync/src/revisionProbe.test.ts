import { describe, expect, it, vi } from 'vitest';
import {
  createOperationsRevisionProbe,
  OPERATIONS_REVISION_SCOPES,
  readOperationsRevisions,
} from './revisionProbe';

const map = (orders = '1') => ({
  configuration: '1',
  orders,
  inventory: '1',
  purchasing: '1',
  staff: '1',
  whatsapp: '1',
});
describe('Operations foreground scoped revisions', () => {
  it('initializes with authoritative catchup, idle does not fetch full scopes, lower revision invalidates', async () => {
    let time = 0,
      visible = true;
    const read = vi.fn().mockResolvedValue(map('900719925474099300001'));
    const refresh = vi.fn().mockResolvedValue(undefined);
    const probe = createOperationsRevisionProbe({
      read,
      refresh,
      isVisible: () => visible,
      now: () => time,
    });
    await probe.tick();
    expect(refresh).toHaveBeenLastCalledWith(OPERATIONS_REVISION_SCOPES);
    time = 5000;
    await probe.tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    read.mockResolvedValue(map('0'));
    time = 10000;
    await probe.tick();
    expect(refresh).toHaveBeenLastCalledWith(['orders']);
    visible = false;
    time = 20000;
    await probe.tick();
    expect(read).toHaveBeenCalledTimes(3);
    visible = true;
    await probe.tick(true);
    expect(refresh).toHaveBeenLastCalledWith(OPERATIONS_REVISION_SCOPES);
    probe.stop();
    await probe.tick(true);
    expect(read).toHaveBeenCalledTimes(4);
  });
  it('one request in flight, reconnect dirties and reruns exactly once', async () => {
    let resolve!: (value: ReturnType<typeof map>) => void;
    const read = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
      .mockResolvedValue(map());
    const refresh = vi.fn().mockResolvedValue(undefined);
    const probe = createOperationsRevisionProbe({ read, refresh, isVisible: () => true });
    const pending = probe.tick();
    await probe.tick(true);
    await probe.tick(true);
    expect(read).toHaveBeenCalledTimes(1);
    resolve(map());
    await pending;
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('failure keeps fallback authoritative, backoff prevents hammering, failed refresh is not acknowledged', async () => {
    let time = 0;
    const read = vi.fn().mockRejectedValueOnce(Error('503')).mockResolvedValue(map());
    const refresh = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(undefined);
    const probe = createOperationsRevisionProbe({
      read,
      refresh,
      isVisible: () => true,
      now: () => time,
    });
    await probe.tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    time = 5000;
    await probe.tick();
    expect(read).toHaveBeenCalledTimes(1);
    time = 15000;
    await probe.tick();
    expect(refresh).toHaveBeenLastCalledWith(OPERATIONS_REVISION_SCOPES);
    time = 20000;
    await probe.tick();
    expect(refresh).toHaveBeenCalledTimes(2);
    time = 45000;
    await probe.tick();
    expect(refresh).toHaveBeenCalledTimes(3);
  });
  it('rejects wrong shop and non-decimal counters without trusting record data', async () => {
    const id = 'shop' as never;
    const original = globalThis.fetch;
    try {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ shopId: 'other', scopes: map() })));
      await expect(readOperationsRevisions('https://example.test/sync', id)).rejects.toThrow(
        'scope mismatch',
      );
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ shopId: 'shop', scopes: { ...map(), orders: 1 } })),
        );
      await expect(readOperationsRevisions('https://example.test/sync', id)).rejects.toThrow(
        'revision invalid',
      );
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ shopId: 'shop', scopes: map('900719925474099300001') })),
        );
      expect((await readOperationsRevisions('https://example.test/sync', id)).orders).toBe(
        '900719925474099300001',
      );
      expect(globalThis.fetch).toHaveBeenCalledWith(
        new URL('https://example.test/sync?revisions=1'),
        expect.objectContaining({ method: 'GET', cache: 'no-store' }),
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

it('a burst of socket hints dirties the in-flight authoritative read without full refresh or retry hammer', async () => {
  let resolve!: (r: ReturnType<typeof map>) => void;
  const read = vi
    .fn()
    .mockResolvedValueOnce(map())
    .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
    .mockResolvedValue(map('2'));
  const refresh = vi.fn().mockResolvedValue(undefined);
  const probe = createOperationsRevisionProbe({ read, refresh, isVisible: () => true });
  await probe.tick();
  const active = probe.tick();
  await probe.wake();
  await probe.wake();
  expect(read).toHaveBeenCalledTimes(2);
  resolve(map());
  await active;
  await vi.waitFor(() => expect(refresh).toHaveBeenLastCalledWith(['orders']));
  expect(read).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledTimes(2);
  read.mockRejectedValue(Error('offline'));
  await probe.wake();
  await probe.wake();
  await probe.wake();
  expect(read).toHaveBeenCalledTimes(4);
});
