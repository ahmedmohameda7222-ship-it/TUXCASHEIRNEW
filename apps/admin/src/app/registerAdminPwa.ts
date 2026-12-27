import { toast } from 'sonner';

export function registerAdminPwa() {
  if (
    !import.meta.env.PROD ||
    !('serviceWorker' in navigator) ||
    location.hostname === 'appassets.androidplatform.net'
  )
    return;
  void navigator.serviceWorker
    .register('/admin-sw.js')
    .then((registration) => {
      let announced = false;
      const showUpdate = () => {
        if (announced || !navigator.serviceWorker.controller || !registration.waiting) return;
        announced = true;
        toast.info(
          'Update ready. Finish your current work, close all TUX Admin windows and reopen.',
          {
            duration: 12000,
          },
        );
      };
      showUpdate();
      registration.addEventListener('updatefound', () => {
        registration.installing?.addEventListener('statechange', showUpdate);
      });
    })
    .catch(() => {
      // Installation is optional; the ordinary online Admin remains usable.
    });
}
