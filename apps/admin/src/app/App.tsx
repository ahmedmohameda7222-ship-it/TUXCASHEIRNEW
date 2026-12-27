import { Suspense } from 'react';
import { toast } from 'sonner';

import { LoginPage } from '../auth/LoginPage';
import { AdminSessionProvider } from '../auth/AdminSessionProvider';
import { useAdminSession } from '../auth/useAdminSession';
import { AdminShell } from '../components/shell/AdminShell';
import { LoadingState } from '../components/feedback/AdminStates';
import { ShopScopeProvider, initialShopScope } from '../shops/ShopScopeProvider';
import { AdminRoutes } from './routes';
import { AdminRevisionProbe } from './AdminRevisionProbeMount';

function AdminAppContent() {
  const session = useAdminSession();
  if (session.state.status === 'loading') {
    return (
      <main className="admin-entry" aria-busy="true">
        <section className="admin-entry__card">
          <p className="admin-entry__eyebrow">TUX Admin</p>
          <h1>Loading…</h1>
        </section>
      </main>
    );
  }
  if (session.state.status === 'unavailable') {
    const offline = session.state.reason === 'connection';
    return (
      <main className="admin-entry" aria-labelledby="session-unavailable-title">
        <section className="admin-entry__card">
          <p className="admin-entry__eyebrow">TUX Admin</p>
          <h1 id="session-unavailable-title">
            {offline ? 'Connection unavailable' : 'Session unavailable'}
          </h1>
          <p role="alert">
            {offline
              ? 'Reconnect to verify your Admin session. Admin changes need an internet connection.'
              : 'TUX could not verify your session. Try again before continuing.'}
          </p>
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => void session.refresh()}
          >
            Try again
          </button>
        </section>
      </main>
    );
  }
  if (session.state.status === 'unauthenticated') return <LoginPage login={session.login} />;

  const principal = session.state.session.principal;
  if (initialShopScope(principal).kind !== 'shop')
    return (
      <main className="admin-entry">
        <section className="admin-entry__card">
          <h1>Restaurant unavailable</h1>
          <p role="alert">
            No unique active restaurant is available for this account. Sign in again or contact the
            owner.
          </p>
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => {
              void session
                .logout()
                .catch(() => toast.error('Sign-out could not complete. Reconnect and try again.'));
            }}
          >
            Sign out
          </button>
        </section>
      </main>
    );
  return (
    <ShopScopeProvider principal={principal}>
      <AdminRevisionProbe />
      <AdminShell
        principal={principal}
        onLogout={() => {
          void session
            .logout()
            .catch(() => toast.error('Sign-out could not complete. Reconnect and try again.'));
        }}
      >
        <Suspense fallback={<LoadingState title="Loading management workspace" />}>
          <AdminRoutes principal={principal} />
        </Suspense>
      </AdminShell>
    </ShopScopeProvider>
  );
}

export default function App() {
  return (
    <AdminSessionProvider>
      <AdminAppContent />
    </AdminSessionProvider>
  );
}
