import {
  Bell,
  Boxes,
  Building2,
  ClipboardList,
  ContactRound,
  FileBarChart2,
  Home,
  Landmark,
  MessageCircleMore,
  PackageSearch,
  ReceiptText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Truck,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { Link, useLocation } from 'wouter';

import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { ADMIN_NAV_GROUPS, ADMIN_ROUTES, routeIsPermitted } from '../../app/routes';
import { BrandLogo } from '../ui/BrandLogo';
import { SidebarToggleIcon } from '../ui/SidebarToggleIcon';

const ICONS: Record<string, LucideIcon> = {
  '/': Home,
  '/orders': ReceiptText,
  '/catalog/products': Boxes,
  '/inventory': PackageSearch,
  '/customers': ContactRound,
  '/purchasing': ShoppingCart,
  '/staff': UsersRound,
  '/delivery': Truck,
  '/finance': Landmark,
  '/reports': FileBarChart2,
  '/alerts': Bell,
  '/devices': Building2,
  '/whatsapp': MessageCircleMore,
  '/settings': Settings,
  '/audit': ShieldCheck,
};

function routeIsActive(currentPath: string, href: string): boolean {
  return href === '/'
    ? currentPath === '/'
    : currentPath === href || currentPath.startsWith(`${href}/`);
}

type DesktopSidebarProps = {
  principal: AdminSessionPrincipal;
  currentPath?: string;
  collapsed?: boolean;
  onToggle?(): void;
};

function DesktopSidebarView({
  principal,
  currentPath,
  collapsed = false,
  onToggle,
}: DesktopSidebarProps & { currentPath: string }) {
  const routes = ADMIN_ROUTES.filter(
    (route) => route.path !== '/more' && routeIsPermitted(principal, route.path),
  );
  return (
    <aside className="admin-sidebar" data-admin-desktop-nav>
      <div className="admin-sidebar__identity" aria-label="TUX Admin">
        <BrandLogo size={40} />
        <span className="admin-sidebar__brand">TUX Admin</span>
        {onToggle ? (
          <button
            className="admin-icon-button admin-sidebar__toggle"
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <SidebarToggleIcon />
          </button>
        ) : null}
      </div>
      <nav className="admin-sidebar__nav" aria-label="Admin sections">
        {ADMIN_NAV_GROUPS.map((group) => {
          const entries = routes.filter((route) => group.paths.some((path) => path === route.path));
          if (entries.length === 0) return null;
          return (
            <div className="admin-sidebar__group" key={group.label}>
              <h2 className="admin-sidebar__group-title">{group.label}</h2>
              {entries.map((route) => {
                const Icon = ICONS[route.path] ?? ClipboardList;
                const active =
                  routeIsActive(currentPath, route.path) &&
                  !entries.some(
                    (other) =>
                      other.path !== route.path &&
                      other.path.startsWith(`${route.path}/`) &&
                      routeIsActive(currentPath, other.path),
                  );
                return (
                  <Link
                    className={active ? 'admin-sidebar__link is-active' : 'admin-sidebar__link'}
                    href={route.path}
                    aria-label={route.label}
                    title={collapsed ? route.label : undefined}
                    aria-current={active ? 'page' : undefined}
                    key={route.path}
                  >
                    <Icon size={19} aria-hidden="true" />
                    <span aria-hidden="true">{route.label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}

function RoutedDesktopSidebar(props: Omit<DesktopSidebarProps, 'currentPath'>) {
  const [currentPath] = useLocation();
  return <DesktopSidebarView {...props} currentPath={currentPath} />;
}

export function DesktopSidebar({ currentPath, ...props }: DesktopSidebarProps) {
  return currentPath === undefined ? (
    <RoutedDesktopSidebar {...props} />
  ) : (
    <DesktopSidebarView {...props} currentPath={currentPath} />
  );
}
