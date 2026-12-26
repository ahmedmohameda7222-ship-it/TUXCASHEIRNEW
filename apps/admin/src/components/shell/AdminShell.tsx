import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { useState, type PropsWithChildren, type ReactNode } from 'react';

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
  shopControl,
  onLogout,
  children,
}: PropsWithChildren<{
  principal: AdminSessionPrincipal;
  shopControl?: ReactNode;
  onLogout(): void;
}>) {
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
      <div className="admin-shell" data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}>
        <a href="#main-content" className="admin-skip-link">
          Skip to main content
        </a>
        <DesktopSidebar
          principal={principal}
          collapsed={sidebarCollapsed}
          onToggle={toggleSidebar}
        />
        <div className="admin-shell__workspace">
          <AdminTopBar principal={principal} shopControl={shopControl} onLogout={onLogout} />
          <div className="admin-shell__body">
            <main id="main-content" tabIndex={-1} className="admin-shell__content">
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
