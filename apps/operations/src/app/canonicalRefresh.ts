import type { TuxCanonicalChange } from '@tux/platform-contracts';
const EVENT = 'tux:canonical-projection-changed';
export function publishCanonicalChange(change: TuxCanonicalChange): void {
  if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function')
    window.dispatchEvent(new CustomEvent(EVENT, { detail: change }));
}
export function subscribeCanonicalRefresh(
  shopId: string | undefined,
  kind: TuxCanonicalChange['kind'],
  listener: () => void,
): () => void {
  const receive = (change: TuxCanonicalChange) => {
    if ((shopId === undefined || change.shopId === shopId) && change.kind === kind) listener();
  };
  const onEvent = (event: Event) => {
    const change = (event as CustomEvent<TuxCanonicalChange>).detail;
    if (change) receive(change);
  };
  window.addEventListener(EVENT, onEvent);
  const offDesktop = window.tuxDesktop?.sync.subscribeCanonicalChange?.(receive);
  return () => {
    window.removeEventListener(EVENT, onEvent);
    offDesktop?.();
  };
}

/** Coalesce canonical hints while a local mutation/dialog owns a workspace.
 * Late reads cannot replace newer local optimistic/committed responses. */
export function createCanonicalRefreshGate<T>(input: {
  read: () => Promise<T>;
  apply: (value: T) => void;
  isReady: () => boolean;
  revision: () => number;
}) {
  let disposed = false,
    running = false,
    pending = false;
  const pump = async (): Promise<void> => {
    if (disposed || running || !pending || !input.isReady()) return;
    pending = false;
    running = true;
    const revision = input.revision();
    try {
      const result = await input.read();
      if (!disposed && input.isReady() && input.revision() === revision) input.apply(result);
      else if (!disposed) pending = true;
    } catch {
      /* preserve current visible data */
    } finally {
      running = false;
      if (pending && !disposed) void pump();
    }
  };
  return {
    request() {
      pending = true;
      void pump();
    },
    resume() {
      void pump();
    },
    dispose() {
      disposed = true;
      pending = false;
    },
  };
}
