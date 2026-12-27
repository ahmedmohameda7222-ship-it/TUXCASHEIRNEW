import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { useEffect, useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useLocation } from 'wouter';
import { WifiOff } from 'lucide-react';

import { AdminDockContext } from '../layout/AdminDockContext';
import { AdminTopBar } from './AdminTopBar';
import { DesktopSidebar } from './DesktopSidebar';
import { MobileTabBar, type AdminPrimaryDestination } from './MobileTabBar';

export function primaryDestinationsFor(
  principal: AdminSessionPrincipal,
): AdminPrimaryDestination[] {
  const result: AdminPrimaryDestination[] = ['home'];
  if (principal.permissions.includes('orders.view')) result.push('orders');
  if (principal.permissions.includes('catalog.view')) result.push('catalog');
  if (principal.permissions.includes('inventory.view')) result.push('inventory');
  result.push('more');
  return result;
}

export function AdminShell({
  principal,
  onLogout,
  children,
}: PropsWithChildren<{
  principal: AdminSessionPrincipal;
  onLogout(): void;
}>) {
  const [location] = useLocation();
  const shellRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const nav = shellRef.current?.querySelector<HTMLElement>('[data-admin-mobile-nav]');
    if (!nav) return;
    const measure = () => {
      const height = nav.getBoundingClientRect().height;
      if (height > 0)
        document.documentElement.style.setProperty(
          '--admin-mobile-nav-occupied',
          `${Math.ceil(height)}px`,
        );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--admin-mobile-nav-occupied');
    };
  }, []);
  const [online, setOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false,
  );
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('tux-admin-sidebar-collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [dockHost, setDockHost] = useState<HTMLDivElement | null>(null);
  function toggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try {
      localStorage.setItem('tux-admin-sidebar-collapsed', String(next));
    } catch {
      /* preference is optional */
    }
  }
  return (
    <AdminDockContext.Provider value={dockHost}>
      <div
        className="admin-shell"
        ref={shellRef}
        data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
        data-mobile-brand={location === '/' || location === '/more' ? 'true' : 'false'}
      >
        <a href="#main-content" className="admin-skip-link">
          Skip to main content
        </a>
        <DesktopSidebar
          principal={principal}
          collapsed={sidebarCollapsed}
          onToggle={toggleSidebar}
        />
        <div className="admin-shell__workspace">
          <AdminTopBar principal={principal} onLogout={onLogout} />
          <div className="admin-shell__body">
            <main id="main-content" tabIndex={-1} className="admin-shell__content">
              {!online ? (
                <div className="admin-offline-notice" role="status">
                  <WifiOff size={18} aria-hidden="true" />
                  <span>
                    <strong>Offline · read-only</strong>
                    <small>
                      Displayed information may be out of date. Reconnect to save changes.
                    </small>
                  </span>
                </div>
              ) : null}
              {children}
            </main>
            <div className="admin-shell__dock" ref={setDockHost} />
          </div>
        </div>
        <MobileTabBar permitted={primaryDestinationsFor(principal)} />
      </div>
    </AdminDockContext.Provider>
  );
}
