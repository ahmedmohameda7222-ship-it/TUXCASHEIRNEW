import { RealtimeClient } from '@supabase/realtime-js';

export interface PrivateRealtimeLease {
  readonly shopId: string;
  readonly topic: string;
  readonly expiresIn: number;
  readonly projectUrl: string;
  readonly publishableKey: string;
}
type ConnectionEvents = {
  hint: (payload: unknown) => void;
  connected: () => void;
  failed: () => void;
};
export type RealtimeHintConnector = (
  lease: PrivateRealtimeLease,
  events: ConnectionEvents,
) => () => void;
export function parsePrivateRealtimeLease(
  value: unknown,
  shopId: string,
  namespace: 'admin' | 'operations',
): PrivateRealtimeLease {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('realtime_lease_invalid');
  const r = value as Record<string, unknown>;
  if (
    r.shopId !== shopId ||
    typeof r.topic !== 'string' ||
    !new RegExp(`^tux:${namespace}:hint:[0-9a-f]{64}$`).test(r.topic) ||
    typeof r.expiresIn !== 'number' ||
    !Number.isSafeInteger(r.expiresIn) ||
    r.expiresIn < 1 ||
    r.expiresIn > 120 ||
    typeof r.projectUrl !== 'string' ||
    typeof r.publishableKey !== 'string' ||
    r.publishableKey.length > 4096
  )
    throw new Error('realtime_lease_invalid');
  const u = new URL(r.projectUrl);
  if (
    u.origin !== r.projectUrl ||
    u.username ||
    u.password ||
    (u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
  )
    throw new Error('realtime_origin_invalid');
  if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(r.publishableKey))
    try {
      const p = r.publishableKey.split('.');
      if (p.length !== 3 || !p.every((s) => /^[A-Za-z0-9_-]+$/.test(s))) throw new Error();
      if (
        (JSON.parse(atob(p[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>)
          .role !== 'anon'
      )
        throw new Error();
    } catch {
      throw new Error('realtime_public_key_invalid');
    }
  return {
    shopId,
    topic: r.topic,
    expiresIn: r.expiresIn,
    projectUrl: r.projectUrl,
    publishableKey: r.publishableKey,
  };
}
function memoryStorage(): Storage {
  const v = new Map<string, string>();
  return {
    get length() {
      return v.size;
    },
    clear: () => v.clear(),
    getItem: (k) => v.get(k) ?? null,
    key: (i) => Array.from(v.keys())[i] ?? null,
    removeItem: (k) => {
      v.delete(k);
    },
    setItem: (k, x) => {
      v.set(k, x);
    },
  };
}
/** Private receive-only stream. No session token, provider secret or persistent credential store. */
export const connectPrivateRealtime: RealtimeHintConnector = (lease, events) => {
  let stopped = false;
  const client = new RealtimeClient(`${lease.projectUrl.replace(/^http/, 'ws')}/realtime/v1`, {
    params: { apikey: lease.publishableKey },
    timeout: 5000,
    sessionStorage: memoryStorage(),
  });
  void (async () => {
    try {
      if (!lease.publishableKey.startsWith('sb_publishable_'))
        await client.setAuth(lease.publishableKey);
      if (stopped) return;
      client
        .channel(lease.topic, { config: { private: true, broadcast: { ack: false, self: false } } })
        .on('broadcast', { event: 'invalidate' }, (message) => {
          if (!stopped) events.hint(message.payload);
        })
        .subscribe((status) => {
          if (stopped) return;
          if (status === 'SUBSCRIBED') events.connected();
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED')
            events.failed();
        });
    } catch {
      if (!stopped) events.failed();
    }
  })();
  return () => {
    stopped = true;
    void client.removeAllChannels().catch(() => undefined);
    client.disconnect();
  };
};
function validHint(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    (value as Record<string, unknown>).kind === 'invalidate'
  );
}
/** The socket only wakes the existing authenticated revision path. */
export function startPrivateRealtimeHints(input: {
  readonly shopId: string;
  readonly namespace: 'admin' | 'operations';
  readonly expectedOrigin?: string;
  readonly available: () => boolean;
  readonly readLease: (signal: AbortSignal) => Promise<unknown>;
  readonly onHint: () => void;
  readonly onReconnect: () => void;
  readonly connect?: RealtimeHintConnector;
}) {
  let stopped = false,
    running = false,
    generation = 0,
    failures = 0,
    joined = false,
    resumeRequested = false;
  let timer: ReturnType<typeof setTimeout> | undefined,
    hintTimer: ReturnType<typeof setTimeout> | undefined,
    abort: AbortController | undefined,
    cleanup: (() => void) | undefined,
    leaseEnds = 0;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const clearHint = () => {
    if (hintTimer !== undefined) clearTimeout(hintTimer);
    hintTimer = undefined;
  };
  const disconnect = () => {
    const close = cleanup;
    cleanup = undefined;
    joined = false;
    leaseEnds = 0;
    clearHint();
    close?.();
  };
  const schedule = (delay: number) => {
    clear();
    if (!stopped && input.available()) timer = setTimeout(() => void open(), delay);
  };
  const retry = () => {
    generation++;
    abort?.abort();
    disconnect();
    failures++;
    schedule(Math.min(60000, 15000 * 2 ** Math.min(failures - 1, 2)));
  };
  async function open() {
    timer = undefined;
    if (stopped || running || !input.available()) return;
    const epoch = ++generation;
    disconnect();
    running = true;
    const c = new AbortController();
    abort = c;
    const timeout = setTimeout(() => c.abort(), 10000);
    try {
      const raw = await input.readLease(c.signal);
      if (stopped || epoch !== generation || !input.available()) return;
      if (c.signal.aborted) throw new Error('realtime_lease_timeout');
      const lease = parsePrivateRealtimeLease(raw, input.shopId, input.namespace);
      if (input.expectedOrigin && lease.projectUrl !== input.expectedOrigin)
        throw new Error('realtime_origin_mismatch');
      if (lease.expiresIn <= 20) {
        retry();
        return;
      }
      leaseEnds = Date.now() + lease.expiresIn * 1000;
      const alive = () =>
        !stopped && epoch === generation && input.available() && Date.now() < leaseEnds;
      const close = (input.connect ?? connectPrivateRealtime)(lease, {
        hint(payload) {
          if (!alive() || !joined || !validHint(payload) || hintTimer !== undefined) return;
          hintTimer = setTimeout(() => {
            hintTimer = undefined;
            if (alive() && joined) input.onHint();
          }, 100);
        },
        connected() {
          if (!alive()) return;
          joined = true;
          failures = 0;
          input.onReconnect();
        },
        failed() {
          if (epoch === generation && !stopped) retry();
        },
      });
      if (epoch !== generation || stopped) {
        close();
        return;
      }
      cleanup = close;
      schedule((lease.expiresIn - 20) * 1000);
    } catch {
      if (!stopped && epoch === generation) retry();
    } finally {
      clearTimeout(timeout);
      if (abort === c) abort = undefined;
      running = false;
      if (resumeRequested) {
        resumeRequested = false;
        if (!stopped && input.available() && !cleanup) schedule(0);
      }
    }
  }
  schedule(0);
  return {
    wake() {
      if (stopped || !input.available() || cleanup) return;
      if (running) {
        resumeRequested = true;
        return;
      }
      schedule(0);
    },
    pause() {
      generation++;
      resumeRequested = false;
      clear();
      abort?.abort();
      disconnect();
    },
    stop() {
      stopped = true;
      generation++;
      resumeRequested = false;
      clear();
      abort?.abort();
      disconnect();
    },
  };
}

/** Fetch a device-authorized expiring capability through the existing sync endpoint. */
export async function readOperationsRealtimeLease(
  endpoint: string,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
): Promise<unknown> {
  const url = new URL(endpoint);
  url.searchParams.set('realtime', '1');
  const response = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
    ...(headers ? { headers } : {}),
  });
  if (!response.ok) throw new Error('realtime_unavailable');
  return response.json();
}
