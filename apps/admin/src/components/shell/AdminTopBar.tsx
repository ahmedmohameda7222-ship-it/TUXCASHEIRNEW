import { LogOut } from 'lucide-react';
import type { ReactNode } from 'react';

import { BrandLogo } from '../ui/BrandLogo';

export function AdminTopBar({
  shopControl,
  onLogout,
}: {
  shopControl?: ReactNode;
  onLogout(): void;
}) {
  return (
    <header className="admin-topbar">
      <div className="admin-topbar__mobile-brand">
        <BrandLogo size={32} />
        <strong>
          TUX<span className="admin-brand-suffix"> Admin</span>
        </strong>
      </div>
      <div className="admin-topbar__spacer" />
      {shopControl}
      <button
        className="admin-icon-button admin-topbar__logout"
        type="button"
        aria-label="Log out"
        onClick={onLogout}
      >
        <LogOut size={18} aria-hidden="true" />
        <span aria-hidden="true">Log out</span>
      </button>
    </header>
  );
}
