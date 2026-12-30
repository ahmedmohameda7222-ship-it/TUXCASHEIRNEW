export const ADMIN_REVISION_SCOPES = [
  'configuration',
  'orders',
  'inventory',
  'purchasing',
  'finance',
  'staff',
  'customers',
  'whatsapp',
] as const;
export type Scope = (typeof ADMIN_REVISION_SCOPES)[number];
export type RevisionMap = Record<Scope, string>;

export function parseAdminRevisionMap(value: unknown, shopId: string): RevisionMap {
  if (!value || typeof value !== 'object') throw new Error('revision_response_invalid');
  const row = value as { shopId?: unknown; scopes?: unknown };
  if (
    row.shopId !== shopId ||
    !row.scopes ||
    typeof row.scopes !== 'object' ||
    Array.isArray(row.scopes)
  )
    throw new Error('revision_scope_mismatch');
  const scopes = row.scopes as Record<string, unknown>;
  if (Object.keys(scopes).length !== ADMIN_REVISION_SCOPES.length)
    throw new Error('revision_response_invalid');
  for (const scope of ADMIN_REVISION_SCOPES)
    if (typeof scopes[scope] !== 'string' || !/^(0|[1-9][0-9]*)$/.test(scopes[scope] as string))
      throw new Error('revision_response_invalid');
  return Object.fromEntries(ADMIN_REVISION_SCOPES.map((s) => [s, scopes[s]])) as RevisionMap;
}

const deps: Record<Scope, readonly string[]> = {
  configuration: [
    'catalog',
    'delivery',
    'restaurant-control',
    'delivery-restaurant',
    'public-delivery-release',
    'home',
    'reports',
    'finance',
    'finance-ops',
  ],
  orders: ['orders', 'home', 'finance', 'finance-ops', 'customers', 'reports'],
  inventory: ['inventory', 'catalog', 'home', 'purchasing', 'reports'],
  purchasing: ['purchasing', 'inventory', 'catalog', 'home', 'finance', 'finance-ops', 'reports'],
  finance: ['finance', 'finance-ops', 'home', 'reports'],
  staff: ['staff', 'home', 'finance', 'finance-ops', 'reports'],
  customers: ['customers'],
  whatsapp: ['whatsapp'],
};

export function isRevisionAffectedQuery(
  key: readonly unknown[],
  shopId: string,
  namespace: string,
  scopes: readonly Scope[],
): boolean {
  if (
    key[0] !== 'admin' ||
    typeof key[1] !== 'string' ||
    !scopes.some((scope) => deps[scope].includes(key[1] as string))
  )
    return false;
  switch (key[1]) {
    case 'home':
      return key[2] === 'snapshot' && `${key[3]}:${key[4]}` === namespace && key[5] === shopId;
    case 'reports':
      return key[2] === namespace && key[4] === shopId;
    case 'delivery-restaurant':
    case 'public-delivery-release':
    case 'restaurant-control':
    case 'finance-ops':
      return key[2] === namespace && key[3] === shopId;
    case 'whatsapp':
      return key[2] === shopId && key[3] === namespace;
    case 'finance':
      if (key[2] !== shopId) return false;
      if (key[3] === 'workspace') return key[4] === namespace;
      if (key[3] === 'history') return key[6] === namespace;
      if (key[3] === 'daily-close' || key[3] === 'daily-close-orders' || key[3] === 'distributions')
        return namespace.split(':')[1] === key[4];
      return false;
    case 'staff':
      return key[2] === shopId && (key[3] !== 'owners' || `${key[4]}:${key[5]}` === namespace);
    default:
      return key[2] === shopId;
  }
}

/** A revision is a hint, never a business-state payload. A failed or deferred
 * authoritative refresh cannot advance the accepted baseline. */
export function startAdminRevisionProbe(input: {
  read: (signal: AbortSignal) => Promise<RevisionMap>;
  refresh: (scopes: readonly Scope[]) => Promise<boolean>;
  available: () => boolean;
  blocked: () => boolean;
}) {
  let disposed = false,
    running = false,
    catchUp = true,
    queued = false,
    failures = 0,
    epoch = 0;
  let baseline: RevisionMap | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay: number) => {
    clear();
    if (!disposed && input.available()) timer = setTimeout(() => void tick(), delay);
  };
  async function tick() {
    timer = undefined;
    if (disposed || running || !input.available()) return;
    if (input.blocked()) {
      schedule(5000);
      return;
    }
    running = true;
    const active = new AbortController();
    controller = active;
    const signal = active.signal,
      startedEpoch = epoch;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      active.abort();
    }, 10_000);
    try {
      const latest = await input.read(signal);
      clearTimeout(timeout);
      if (disposed || signal.aborted || startedEpoch !== epoch || !input.available()) {
        catchUp = true;
        return;
      }
      if (input.blocked()) {
        catchUp = true;
        return;
      }
      const changed =
        catchUp || !baseline
          ? [...ADMIN_REVISION_SCOPES]
          : ADMIN_REVISION_SCOPES.filter((s) => baseline?.[s] !== latest[s]);
      if (changed.length && !(await input.refresh(changed))) return;
      if (!disposed && !signal.aborted && startedEpoch === epoch && input.available()) {
        baseline = latest;
        catchUp = false;
        failures = 0;
      }
    } catch {
      if (!signal.aborted || timedOut) {
        failures++;
        catchUp = true;
      }
    } finally {
      clearTimeout(timeout);
      running = false;
      controller = undefined;
      if (!disposed) {
        const delay = queued ? 0 : Math.min(60_000, 5000 * 2 ** Math.min(failures, 4));
        queued = false;
        schedule(delay);
      }
    }
  }
  schedule(0);
  return {
    wake(reconnect = false) {
      if (disposed) return;
      if (reconnect) {
        catchUp = true;
        epoch++;
      }
      if (running) {
        queued = true;
        return;
      }
      schedule(0);
    },
    pause() {
      clear();
      controller?.abort();
      catchUp = true;
      epoch++;
    },
    stop() {
      disposed = true;
      clear();
      controller?.abort();
    },
  };
}
