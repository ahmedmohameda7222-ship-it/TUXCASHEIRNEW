import { LogOut, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { BrandLogo } from '../ui/BrandLogo';
import { MyProfileDialog } from '../../auth/MyProfileDialog';

export function AdminTopBar({
  shopControl,
  onLogout,
  principal,
}: {
  shopControl?: ReactNode;
  onLogout(): void;
  principal: AdminSessionPrincipal;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);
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
      <div className="admin-user-control" ref={root}>
        <button
          ref={toggle}
          className="admin-icon-button admin-user-toggle"
          type="button"
          aria-label="User menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <UserRound size={20} aria-hidden="true" />
        </button>
        {menuOpen ? (
          <div className="admin-user-menu" aria-label="Account options">
            <div className="admin-user-menu__name">
              <strong>{principal.displayName ?? 'My account'}</strong>
              <small>
                {principal.role === 'OWNER'
                  ? 'Owner'
                  : principal.role === 'ADMIN'
                    ? 'Administrator'
                    : principal.role === 'MANAGER'
                      ? 'Manager'
                      : 'Staff'}
              </small>
            </div>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setProfileOpen(true);
              }}
            >
              <UserRound size={18} aria-hidden="true" />
              My profile
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onLogout();
              }}
            >
              <LogOut size={18} aria-hidden="true" />
              Sign out
            </button>
          </div>
        ) : null}
      </div>
      {profileOpen ? (
        <MyProfileDialog
          principal={principal}
          onClose={() => {
            setProfileOpen(false);
            toggle.current?.focus();
          }}
        />
      ) : null}
    </header>
  );
}
