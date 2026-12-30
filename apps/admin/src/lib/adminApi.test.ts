import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  adminFetch,
  hasPendingAdminWrites,
  subscribeAdminSessionRevocation,
  advanceAdminSessionEpoch,
} from './adminApi';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('adminFetch error contracts', () => {
  it('preserves domain codes from non-2xx command-result payloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: false, code: 'stale_employee' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    await expect(adminFetch('/api/admin/staff')).rejects.toMatchObject({
      status: 409,
      errorCode: 'stale_employee',
      message: 'stale_employee',
    });
  });

  it('keeps the canonical error field as the first choice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'permission_forbidden', code: 'ignored_code' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    await expect(adminFetch('/api/admin/staff')).rejects.toMatchObject({
      status: 403,
      errorCode: 'permission_forbidden',
    });
  });
});

describe('Admin online-only writes', () => {
  it('does not send an offline mutation or queue it', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const send = vi.fn(
      async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', send);
    await expect(
      adminFetch('/api/admin/finance', { method: 'POST', body: '{}' }, 'csrf'),
    ).rejects.toThrow(/connection|offline/i);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('PWA update write barrier', () => {
  it('holds every concurrent write until its response settles, without counting realtime lease reads', async () => {
    const completions: Array<(response: Response) => void> = [];
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((done) => completions.push(done))),
    );
    const lease = adminFetch('/api/admin/session?realtime=1', { method: 'POST' });
    expect(hasPendingAdminWrites()).toBe(false);
    const save = adminFetch('/api/admin/finance', { method: 'POST' });
    const second = adminFetch('/api/admin/delivery', { method: 'PATCH' });
    expect(hasPendingAdminWrites()).toBe(true);
    completions[1]!(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    await save;
    expect(hasPendingAdminWrites()).toBe(true);
    completions[2]!(new Response('{invalid', { headers: { 'content-type': 'application/json' } }));
    await expect(second).rejects.toThrow();
    expect(hasPendingAdminWrites()).toBe(false);
    completions[0]!(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    await lease;
  });
  it('releases the barrier on network rejection', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    await expect(adminFetch('/api/admin/logout', { method: 'POST' })).rejects.toThrow('network');
    expect(hasPendingAdminWrites()).toBe(false);
  });
});

describe('authoritative Admin revocation notifications', () => {
  it('never returns successful sensitive reads from the previous authenticated epoch', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const priorRead = adminFetch('/api/admin/customers');
    advanceAdminSessionEpoch();
    finish(
      new Response('{"customer":"Private previous owner fixture"}', {
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(priorRead).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not deliver stale mutation results or pretend the previous write was terminal', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const write = adminFetch('/api/admin/finance', { method: 'POST', body: '{}' }, 'csrf');
    expect(hasPendingAdminWrites()).toBe(true);
    advanceAdminSessionEpoch();
    finish(new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
    await expect(write).rejects.toMatchObject({ name: 'AbortError' });
    expect(hasPendingAdminWrites()).toBe(false);
  });

  it('notifies only the current authenticated epoch for 401, never wrong reauth PIN or offline', async () => {
    const revoked = vi.fn();
    const dispose = subscribeAdminSessionRevocation(revoked);
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response('{"error":"invalid_pin"}', {
              status: 401,
              headers: { 'content-type': 'application/json' },
            }),
        ),
      );
      await expect(
        adminFetch('/api/admin/reauth', { method: 'POST' }, 'csrf'),
      ).rejects.toMatchObject({ status: 401 });
      expect(revoked).not.toHaveBeenCalled();
      let delayed!: (response: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              delayed = resolve;
            }),
        ),
      );
      const stale = adminFetch('/api/admin/orders');
      advanceAdminSessionEpoch();
      delayed(
        new Response('{"error":"session_required"}', {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
      expect(revoked).not.toHaveBeenCalled();
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response('malformed proxy body', {
              status: 401,
              headers: { 'content-type': 'application/json' },
            }),
        ),
      );
      await expect(adminFetch('/api/admin/orders')).rejects.toMatchObject({ status: 401 });
      expect(revoked).toHaveBeenCalledTimes(1);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('network');
        }),
      );
      await expect(adminFetch('/api/admin/orders')).rejects.toThrow('network');
      expect(revoked).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });
});
