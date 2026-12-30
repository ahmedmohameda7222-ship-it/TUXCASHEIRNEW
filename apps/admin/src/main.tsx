import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';

import App from './app/App';
import { queryClient } from './app/queryClient';
import { registerNativePdfSave } from './app/nativePdfSave';
import { registerAdminPwa } from './app/registerAdminPwa';
import { migrateLegacyRetainedCommandIds } from './lib/retainedCommandIds';
import './styles/index.css';
// Shared controls load at boot, independent of lazy feature entrypoints.
import './components/ui/primitives.css';
import './styles/hardening.css';

const root = document.getElementById('root');
if (!root) throw new Error('TUX Admin root element is missing');

migrateLegacyRetainedCommandIds();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster
        position="top-center"
        richColors
        theme="system"
        style={{ zIndex: 'var(--tux-z-toast)' }}
        offset={{ top: 'calc(32px + var(--tux-safe-top))' }}
        mobileOffset={{ top: 'calc(16px + var(--tux-safe-top))' }}
      />
    </QueryClientProvider>
  </StrictMode>,
);

registerNativePdfSave();
registerAdminPwa();
