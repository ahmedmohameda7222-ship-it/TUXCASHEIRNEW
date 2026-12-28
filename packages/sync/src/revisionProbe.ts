import type { ShopId } from '@tux/domain';

export const OPERATIONS_REVISION_SCOPES = [
  'configuration',
  'orders',
  'inventory',
  'purchasing',
  'staff',
  'whatsapp',
] as const;
export type OperationsRevisionScope = (typeof OPERATIONS_REVISION_SCOPES)[number];
export type OperationsRevisionMap = Readonly<Record<OperationsRevisionScope, string>>;

export async function readOperationsRevisions(
  endpoint: string,
  shopId: ShopId,
  headers?: Readonly<Record<string, string>>,
): Promise<OperationsRevisionMap> {
  const url = new URL(endpoint);
  url.searchParams.set('revisions', '1');
  const response = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(10_000),
    ...(headers ? { headers } : {}),
  });
  if (!response.ok) throw new Error('Operations revision probe unavailable.');
  const result = (await response.json()) as { shopId?: unknown; scopes?: Record<string, unknown> };
  if (result.shopId !== shopId || result.scopes === null || typeof result.scopes !== 'object')
    throw new Error('Operations revision scope mismatch.');
  const scopes = {} as Record<OperationsRevisionScope, string>;
  for (const scope of OPERATIONS_REVISION_SCOPES) {
    const value = result.scopes[scope];
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value))
      throw new Error('Operations revision invalid.');
    scopes[scope] = value;
  }
  return scopes;
}

/** One foreground probe at a time; dirty focus/reconnect catches up after the
 * in-flight request. A revision is acknowledged only after its authoritative
 * consumer succeeds. Periodic full reads remain the safety fallback for
 * missed invalidations and legacy domains; no outbox state is touched here. */
export function createOperationsRevisionProbe(input: {
  read: () => Promise<OperationsRevisionMap>;
  refresh: (scopes: readonly OperationsRevisionScope[]) => Promise<void>;
  isVisible: () => boolean;
  now?: () => number;
}) {
  const now = input.now ?? Date.now;
  let stopped = false,
    running = false,
    dirty = false,
    dirtyForce = false;
  let baseline: OperationsRevisionMap | null = null;
  let lastCatchup = Number.NEGATIVE_INFINITY,
    retryAt = Number.NEGATIVE_INFINITY;
  const tick = async (force = false, hinted = false): Promise<void> => {
    if (stopped || !input.isVisible()) return;
    if (running) {
      if (force || hinted) {
        dirty = true;
        dirtyForce ||= force;
      }
      return;
    }
    if (!force && now() < retryAt) return;
    running = true;
    let readSucceeded = false;
    try {
      const current = await input.read();
      readSucceeded = true;
      if (stopped || !input.isVisible()) return;
      const all = force || baseline === null || now() - lastCatchup >= 30_000;
      const changed = all
        ? OPERATIONS_REVISION_SCOPES
        : OPERATIONS_REVISION_SCOPES.filter((scope) => current[scope] !== baseline![scope]);
      if (changed.length) await input.refresh(changed);
      if (!stopped) {
        baseline = current;
        if (all) lastCatchup = now();
        retryAt = Number.NEGATIVE_INFINITY;
      }
    } catch {
      // Unavailable/old backend: do not acknowledge revisions. Keep the existing
      // authoritative refresh path on the 15s fallback cadence.
      if (!stopped && input.isVisible()) {
        baseline = null;
        if (!readSucceeded && (now() - lastCatchup >= 15_000 || force)) {
          lastCatchup = now();
          try {
            await input.refresh(OPERATIONS_REVISION_SCOPES);
          } catch {
            /* retry later */
          }
        }
        retryAt = now() + 15_000;
      }
    } finally {
      running = false;
      if (dirty && !stopped) {
        const nextForce = dirtyForce;
        dirty = false;
        dirtyForce = false;
        void tick(nextForce, true);
      }
    }
  };
  return {
    tick,
    wake: () => tick(false, true),
    stop() {
      stopped = true;
      dirty = false;
      baseline = null;
    },
  };
}
