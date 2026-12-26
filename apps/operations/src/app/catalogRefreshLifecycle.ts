// Configuration discovery fetches a complete bundle only when its version advances.
// Keep foreground checkout current without overlapping or hidden-tab polling.
export const CATALOG_REFRESH_INTERVAL_MS = 15_000;
type RefreshWindow = Pick<
  Window,
  'setInterval' | 'clearInterval' | 'addEventListener' | 'removeEventListener'
>;
type RefreshDocument = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener'
>;
export function startCatalogRefreshLifecycle(
  hostWindow: RefreshWindow,
  hostDocument: RefreshDocument,
  refresh: () => Promise<void>,
): () => void {
  let stopped = false;
  let inFlight = false;
  const refreshWhenVisible = () => {
    if (stopped || inFlight || hostDocument.visibilityState !== 'visible') return;
    inFlight = true;
    void refresh()
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
      });
  };
  const timer = hostWindow.setInterval(refreshWhenVisible, CATALOG_REFRESH_INTERVAL_MS);
  hostWindow.addEventListener('focus', refreshWhenVisible);
  hostWindow.addEventListener('online', refreshWhenVisible);
  hostDocument.addEventListener('visibilitychange', refreshWhenVisible);
  refreshWhenVisible();
  return () => {
    stopped = true;
    hostWindow.clearInterval(timer);
    hostWindow.removeEventListener('focus', refreshWhenVisible);
    hostWindow.removeEventListener('online', refreshWhenVisible);
    hostDocument.removeEventListener('visibilitychange', refreshWhenVisible);
  };
}
