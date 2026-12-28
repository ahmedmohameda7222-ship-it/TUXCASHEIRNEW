import { toast } from 'sonner';
import { queryClient } from './queryClient';
import { hasPendingAdminWrites } from '../lib/adminApi';

let draftGuard: (() => boolean) | undefined;

// The authenticated shell supplies its existing live draft registry. The
// guard is optional before sign-in or during the initial session check.
export function registerAdminPwaDraftGuard(guard: () => boolean) {
  draftGuard = guard;
  return () => {
    if (draftGuard === guard) draftGuard = undefined;
  };
}

function mayUpdateWindow() {
  if (navigator.onLine === false) {
    toast.warning('Reconnect to update TUX Admin.', { id: 'admin-pwa-update-blocked' });
    return false;
  }
  // Existing editors also expose beforeunload guards. Check those without
  // navigating, so a dirty editor is never forced through a browser prompt.
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  const openDialog = Array.from(document.querySelectorAll('dialog[open], [role="dialog"]')).some(
    (element) => element.getClientRects().length > 0,
  );
  const typedPin = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type="password"]'),
  ).some((input) => input.value.length > 0);
  if (
    draftGuard?.() ||
    unload.defaultPrevented ||
    queryClient.isMutating() > 0 ||
    hasPendingAdminWrites() ||
    openDialog ||
    typedPin
  ) {
    toast.warning('Finish your current work before updating.', { id: 'admin-pwa-update-blocked' });
    return false;
  }
  toast.dismiss('admin-pwa-update-blocked');
  return true;
}

export function registerAdminPwa() {
  if (
    !import.meta.env.PROD ||
    !('serviceWorker' in navigator) ||
    location.hostname === 'appassets.androidplatform.net'
  )
    return;
  const serviceWorker = navigator.serviceWorker;
  const initialController = serviceWorker.controller;
  const toastId = 'admin-pwa-update';
  void serviceWorker
    .register('/admin-sw.js', { updateViaCache: 'none' })
    .then((registration) => {
      let controllerChanged = false;
      let checkAt = 0;
      let announceAfter = 0;
      const remindLater = () => {
        announceAfter = Date.now() + 5 * 60_000;
      };
      const showUpdate = () => {
        if (
          !initialController ||
          !registration.waiting ||
          controllerChanged ||
          Date.now() < announceAfter
        )
          return;
        toast.info('TUX Admin update ready', {
          id: toastId,
          duration: Infinity,
          closeButton: true,
          onDismiss: remindLater,
          action: {
            label: 'Update now',
            onClick: (event) => {
              event.preventDefault();
              if (!mayUpdateWindow()) return;
              // Activation may affect every controlled tab, but it does not
              // navigate any tab. Old static chunks remain available.
              const waiting = registration.waiting;
              if (waiting) waiting.postMessage({ type: 'TUX_ADMIN_ACTIVATE_UPDATE' });
              else if (serviceWorker.controller !== initialController) showReload();
            },
          },
        });
      };
      const showReload = () => {
        if (!initialController || serviceWorker.controller === initialController) return;
        controllerChanged = true;
        if (Date.now() < announceAfter) return;
        toast.info('New version ready', {
          id: toastId,
          duration: Infinity,
          closeButton: true,
          onDismiss: remindLater,
          action: {
            label: 'Reload this window',
            onClick: (event) => {
              event.preventDefault();
              if (!mayUpdateWindow()) return;
              // Some forms contain local UI drafts outside the shared registry.
              // The explicit confirmation remains a final independent safeguard.
              if (window.confirm('Save or finish any edits first. Reload this window now?')) {
                window.location.reload();
              }
            },
          },
        });
      };
      const watch = () => registration.installing?.addEventListener('statechange', showUpdate);
      const checkUpdate = () => {
        if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
        showReload();
        showUpdate();
        if (Date.now() - checkAt < 60_000) return;
        checkAt = Date.now();
        void registration
          .update()
          .then(() => {
            showReload();
            showUpdate();
          })
          .catch(() => {
            // Existing cached shell remains usable if the network is unavailable.
          });
      };
      registration.addEventListener('updatefound', watch);
      watch();
      serviceWorker.addEventListener('controllerchange', () => {
        announceAfter = 0;
        showReload();
      });
      window.addEventListener('focus', checkUpdate);
      window.addEventListener('online', checkUpdate);
      document.addEventListener('visibilitychange', checkUpdate);
      window.setInterval(checkUpdate, 60_000);
      showReload();
      showUpdate();
      checkUpdate();
    })
    .catch(() => {
      // Installation is optional; the ordinary online Admin remains usable.
    });
}
