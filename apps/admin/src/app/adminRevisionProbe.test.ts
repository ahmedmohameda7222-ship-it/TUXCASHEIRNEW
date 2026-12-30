import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  ADMIN_REVISION_SCOPES,
  isRevisionAffectedQuery,
  parseAdminRevisionMap,
  startAdminRevisionProbe,
  type RevisionMap,
} from './adminRevisionProbe';

import { createAdminRevisionQueryRefresh } from './adminRevisionQueryRefresh';

const map = (n = '0') =>
  Object.fromEntries(ADMIN_REVISION_SCOPES.map((s) => [s, n])) as RevisionMap;
const shop = 'shop-a',
  namespace = 'business:owner';
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe('revision probe', () => {
  it('initial catch-up then only changed exact revisions, including decreases and large strings', async () => {
    let next = map();
    const read = vi.fn(async () => next),
      refresh = vi.fn(async () => true);
    const p = startAdminRevisionProbe({
      read,
      refresh,
      available: () => true,
      blocked: () => false,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).toHaveBeenLastCalledWith([...ADMIN_REVISION_SCOPES]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenCalledTimes(1);
      next = { ...next, orders: '9007199254740993' };
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenLastCalledWith(['orders']);
      next = { ...next, orders: '1' };
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenLastCalledWith(['orders']);
      p.wake(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).toHaveBeenLastCalledWith([...ADMIN_REVISION_SCOPES]);
    } finally {
      p.stop();
    }
  });
  it('retains failed/deferred refresh baseline and waits for dirty guard', async () => {
    let next = map(),
      dirty = false;
    const read = vi.fn(async () => next),
      refresh = vi.fn(async () => true).mockResolvedValueOnce(false);
    const p = startAdminRevisionProbe({
      read,
      refresh,
      available: () => true,
      blocked: () => dirty,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(refresh).toHaveBeenLastCalledWith([...ADMIN_REVISION_SCOPES]);
      dirty = true;
      next = { ...next, inventory: '1' };
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(2);
      dirty = false;
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenLastCalledWith(['inventory']);
    } finally {
      p.stop();
    }
  });
  it('reconnect epoch rejects stale in-flight read; no parallel reads, pause/stop abort', async () => {
    let resolve!: (value: RevisionMap) => void;
    let visible = true;
    const read = vi
      .fn(async () => map('2'))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const refresh = vi.fn(async () => true);
    const p = startAdminRevisionProbe({
      read,
      refresh,
      available: () => visible,
      blocked: () => false,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      p.wake(true);
      expect(read).toHaveBeenCalledTimes(1);
      resolve(map('1'));
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      expect(refresh).toHaveBeenCalledTimes(1);
      visible = false;
      p.pause();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(read).toHaveBeenCalledTimes(2);
      visible = true;
      p.wake(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).toHaveBeenCalledTimes(2);
      p.stop();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      p.stop();
    }
  });
  it('backs off after failed probe and catches up without altering auth', async () => {
    const read = vi.fn(async () => map()).mockRejectedValueOnce(new Error('401'));
    const refresh = vi.fn(async () => true);
    const p = startAdminRevisionProbe({
      read,
      refresh,
      available: () => true,
      blocked: () => false,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(refresh).toHaveBeenLastCalledWith([...ADMIN_REVISION_SCOPES]);
    } finally {
      p.stop();
    }
  });
  it('validates exact shop, keys and decimal strings', () => {
    expect(
      parseAdminRevisionMap({ shopId: shop, scopes: map('9007199254740993') }, shop).orders,
    ).toBe('9007199254740993');
    expect(() => parseAdminRevisionMap({ shopId: 'other', scopes: map() }, shop)).toThrow();
    expect(() =>
      parseAdminRevisionMap({ shopId: shop, scopes: { ...map(), orders: 1 } }, shop),
    ).toThrow();
    expect(() =>
      parseAdminRevisionMap({ shopId: shop, scopes: { ...map(), extra: '1' } }, shop),
    ).toThrow();
    expect(() =>
      parseAdminRevisionMap({ shopId: shop, scopes: { ...map(), orders: '01' } }, shop),
    ).toThrow();
  });
  it('matches exact shop and owner namespaces, not unrelated route families', () => {
    const matches = (key: readonly unknown[]) =>
      isRevisionAffectedQuery(key, shop, namespace, ['orders']);
    expect(matches(['admin', 'home', 'snapshot', 'business', 'owner', shop])).toBe(true);
    expect(matches(['admin', 'finance-ops', namespace, shop, 'days'])).toBe(true);
    expect(matches(['admin', 'reports', namespace, 'simple', shop, 'sales'])).toBe(true);
    expect(matches(['admin', 'reports', 'other:owner', 'simple', shop, 'sales'])).toBe(false);
    expect(matches(['admin', 'orders', 'other', 'list'])).toBe(false);
    expect(matches(['admin', 'inventory', shop])).toBe(false);
    expect(
      isRevisionAffectedQuery(
        ['admin', 'whatsapp', shop, 'other:owner', 'conversations'],
        shop,
        namespace,
        ['whatsapp'],
      ),
    ).toBe(false);
  });
  it('refreshes restaurant map and delivery release cache for configuration only in the authorized scope', () => {
    const key = ['admin', 'delivery-restaurant', namespace, shop];
    const release = ['admin', 'public-delivery-release', namespace, shop, 'OWNER'];
    expect(isRevisionAffectedQuery(key, shop, namespace, ['configuration'])).toBe(true);
    expect(isRevisionAffectedQuery(release, shop, namespace, ['configuration'])).toBe(true);
    expect(isRevisionAffectedQuery(release, shop, 'business:other', ['configuration'])).toBe(false);
    expect(isRevisionAffectedQuery(key, 'other', namespace, ['configuration'])).toBe(false);
    expect(isRevisionAffectedQuery(key, shop, namespace, ['orders'])).toBe(false);
  });
  it('invalidates matching inactive caches but refetches only active affected real QueryObservers', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const activeFetch = vi.fn(async () => 2),
      unrelatedFetch = vi.fn(async () => 4),
      inactiveFetch = vi.fn(async () => 6);
    const active = new QueryObserver(client, {
      queryKey: ['admin', 'orders', shop],
      queryFn: activeFetch,
    });
    const unrelated = new QueryObserver(client, {
      queryKey: ['admin', 'inventory', shop],
      queryFn: unrelatedFetch,
    });
    const unsub = active.subscribe(() => undefined),
      off = unrelated.subscribe(() => undefined);
    try {
      await client.fetchQuery({
        queryKey: ['admin', 'orders', shop, 'inactive'],
        queryFn: inactiveFetch,
      });
      await vi.advanceTimersByTimeAsync(0);
      await client.invalidateQueries(
        {
          predicate: ({ queryKey }) =>
            isRevisionAffectedQuery(queryKey, shop, namespace, ['orders']),
          refetchType: 'active',
        },
        { cancelRefetch: false, throwOnError: true },
      );
      expect(activeFetch).toHaveBeenCalledTimes(2);
      expect(unrelatedFetch).toHaveBeenCalledTimes(1);
      expect(inactiveFetch).toHaveBeenCalledTimes(1);
      expect(client.getQueryState(['admin', 'orders', shop, 'inactive'])?.isInvalidated).toBe(true);
    } finally {
      unsub();
      off();
      client.clear();
    }
  });
});

describe('partial revision query catch-up', () => {
  it('immediately refreshes idle KPI, defers one busy list, and never repeats the successful KPI for the same revision', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    let releaseSlow!: (value: string) => void;
    const slowGate = new Promise<string>((resolve) => {
      releaseSlow = resolve;
    });
    const listFetch = vi
      .fn()
      .mockImplementationOnce(() => slowGate)
      .mockResolvedValue('new-list');
    const kpiFetch = vi.fn(async () => 42);
    const otherFetch = vi.fn(async () => 99);
    const list = new QueryObserver(client, {
      queryKey: ['admin', 'orders', shop, 'list'],
      queryFn: listFetch,
    });
    const kpi = new QueryObserver(client, {
      queryKey: ['admin', 'orders', shop, 'kpis'],
      queryFn: kpiFetch,
    });
    const other = new QueryObserver(client, {
      queryKey: ['admin', 'orders', 'another-shop', 'kpis'],
      queryFn: otherFetch,
    });
    const unsubscribe = [list, kpi, other].map((q) => q.subscribe(() => undefined));
    const refresh = createAdminRevisionQueryRefresh({
      client,
      shopId: shop,
      namespace,
      blocked: () => false,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(listFetch).toHaveBeenCalledTimes(1);
      expect(kpiFetch).toHaveBeenCalledTimes(1);
      const revisions = { ...map(), orders: '1' };
      expect(await refresh.refresh(['orders'], revisions)).toBe(false);
      expect(kpiFetch).toHaveBeenCalledTimes(2);
      expect(listFetch).toHaveBeenCalledTimes(1);
      expect(await refresh.refresh(['orders'], revisions)).toBe(false);
      expect(kpiFetch).toHaveBeenCalledTimes(2);
      expect(otherFetch).toHaveBeenCalledTimes(1);
      releaseSlow('old-list');
      await vi.advanceTimersByTimeAsync(0);
      expect(await refresh.refresh(['orders'], revisions)).toBe(true);
      expect(listFetch).toHaveBeenCalledTimes(2);
      expect(kpiFetch).toHaveBeenCalledTimes(2);
      expect(client.getQueryData(['admin', 'orders', shop, 'list'])).toBe('new-list');
    } finally {
      releaseSlow('old-list');
      unsubscribe.forEach((stop) => stop());
      client.clear();
    }
  });
  it('updates already refreshed siblings again only for a newer revision or explicit reconnect and defers while dirty', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    let release!: (value: number) => void;
    const gate = new Promise<number>((resolve) => {
      release = resolve;
    });
    const slow = vi
      .fn()
      .mockImplementationOnce(() => gate)
      .mockResolvedValue(1);
    const fast = vi.fn(async () => 2);
    const list = new QueryObserver(client, {
      queryKey: ['admin', 'orders', shop, 'list'],
      queryFn: slow,
    });
    const metric = new QueryObserver(client, {
      queryKey: ['admin', 'orders', shop, 'kpis'],
      queryFn: fast,
    });
    const stop = [list, metric].map((q) => q.subscribe(() => undefined));
    let dirty = false;
    const refresh = createAdminRevisionQueryRefresh({
      client,
      shopId: shop,
      namespace,
      blocked: () => dirty,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(await refresh.refresh(['orders'], { ...map(), orders: '1' })).toBe(false);
      expect(fast).toHaveBeenCalledTimes(2);
      dirty = true;
      expect(await refresh.refresh(['orders'], { ...map(), orders: '2' })).toBe(false);
      expect(fast).toHaveBeenCalledTimes(2);
      dirty = false;
      expect(await refresh.refresh(['orders'], { ...map(), orders: '2' })).toBe(false);
      expect(fast).toHaveBeenCalledTimes(3);
      refresh.reset();
      expect(await refresh.refresh(['orders'], { ...map(), orders: '2' })).toBe(false);
      expect(fast).toHaveBeenCalledTimes(4);
      release(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(await refresh.refresh(['orders'], { ...map(), orders: '2' })).toBe(true);
      expect(fast).toHaveBeenCalledTimes(4);
      expect(slow).toHaveBeenCalledTimes(2);
    } finally {
      release(0);
      stop.forEach((unsubscribe) => unsubscribe());
      client.clear();
    }
  });
});
