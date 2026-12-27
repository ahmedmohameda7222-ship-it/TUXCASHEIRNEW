import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';

import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { AdminShell, primaryDestinationsFor } from './AdminShell';
import { AdminTopBar } from './AdminTopBar';
import { DesktopSidebar } from './DesktopSidebar';
import { PageScaffold } from '../layout/PageScaffold';
import { MobileTabBar } from './MobileTabBar';

const owner: AdminSessionPrincipal = {
  employeeId: 'employee-1',
  businessId: 'business-1',
  role: 'OWNER',
  permissions: ['orders.view', 'catalog.view', 'inventory.view', 'customers.view', 'finance.view'],
  shopIds: ['shop-a'],
};

function renderAt(path: string, node: ReactNode): string {
  return renderToStaticMarkup(<Router ssrPath={path}>{node}</Router>);
}

describe('adaptive Admin shell', () => {
  it('renders the five approved phone destinations when permitted', () => {
    const html = renderAt(
      '/orders',
      <MobileTabBar
        permitted={['home', 'orders', 'catalog', 'inventory', 'more']}
        currentPath="/orders"
      />,
    );
    for (const label of ['Home', 'Orders', 'Catalog', 'Inventory', 'More']) {
      expect(html).toContain(`>${label}<`);
    }
    expect(html).toContain('href="/orders"');
    expect(html).toContain('aria-current="page"');
  });

  it('keeps tablet rail links named and marks the active section', () => {
    const html = renderAt(
      '/customers',
      <DesktopSidebar principal={owner} currentPath="/customers" />,
    );
    expect(html).toContain('aria-label="Customers"');
    expect(html).toContain('href="/customers"');
    expect(html).toContain('aria-current="page"');
  });

  it('uses a named user-menu button without a separate logout action', () => {
    const html = renderToStaticMarkup(<AdminTopBar principal={owner} onLogout={() => undefined} />);
    expect(html).toContain('aria-label="User menu"');
    expect(html).not.toContain('aria-label="Log out"');
  });

  it('removes a primary destination when the principal lacks its permission', () => {
    const limited: AdminSessionPrincipal = { ...owner, permissions: ['orders.view'] };
    expect(primaryDestinationsFor(limited)).toEqual(['home', 'orders', 'more']);
  });

  it('renders explicit mobile and desktop navigation surfaces around content', () => {
    const html = renderAt(
      '/',
      <AdminShell principal={owner} onLogout={() => undefined}>
        <p>Workspace content</p>
      </AdminShell>,
    );
    expect(html).toContain('data-admin-mobile-nav');
    expect(html).toContain('data-admin-desktop-nav');
    expect(html).toContain('Workspace content');
  });
});

describe('phone page navigation', () => {
  it('gives secondary pages a direct return to More without another title', () => {
    for (const [path, title] of [
      ['/purchasing', 'Purchasing'],
      ['/finance/reconciliation', 'Daily Close'],
      ['/whatsapp', 'WhatsApp'],
    ] as const) {
      const html = renderAt(path, <PageScaffold title={title} />);
      expect(html).toContain('aria-label="Back to More"');
      expect(html).toContain('href="/more"');
      expect(html.match(/<h1/g)).toHaveLength(1);
    }
  });
  it('does not add the More back control on primary pages', () => {
    expect(renderAt('/inventory', <PageScaffold title="Inventory" />)).not.toContain(
      'Back to More',
    );
  });
});
