// The public menu is read-only. Poll only while visible, and refresh immediately
// when the user returns from another tab or reconnects.
export const MENU_REFRESH_INTERVAL_MS = 15_000;
export const MENU_REFRESH_TIMEOUT_MS = 10_000;
export type MenuRefreshReason = 'interval' | 'wake';
export type MenuPauseReason = 'hidden' | 'offline';

type RefreshWindow = Pick<
  Window,
  'setInterval' | 'clearInterval' | 'addEventListener' | 'removeEventListener'
>;
type RefreshDocument = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener'
>;

export function startMenuRefreshLifecycle(
  hostWindow: RefreshWindow,
  hostDocument: RefreshDocument,
  refresh: (reason: MenuRefreshReason) => void,
  pause: (reason: MenuPauseReason) => void = () => undefined,
): () => void {
  const interval = () => {
    if (hostDocument.visibilityState === 'visible') refresh('interval');
  };
  const wake = () => {
    if (hostDocument.visibilityState === 'visible') refresh('wake');
  };
  const visibility = () => {
    if (hostDocument.visibilityState === 'visible') wake();
    else pause('hidden');
  };
  const offline = () => pause('offline');
  const timer = hostWindow.setInterval(interval, MENU_REFRESH_INTERVAL_MS);
  hostWindow.addEventListener('focus', wake);
  hostWindow.addEventListener('online', wake);
  hostWindow.addEventListener('offline', offline);
  hostDocument.addEventListener('visibilitychange', visibility);

  return () => {
    hostWindow.clearInterval(timer);
    hostWindow.removeEventListener('focus', wake);
    hostWindow.removeEventListener('online', wake);
    hostWindow.removeEventListener('offline', offline);
    hostDocument.removeEventListener('visibilitychange', visibility);
  };
}
