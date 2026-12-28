import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { ReceiptText, ShoppingBag, UserRound } from 'lucide-react';
import tuxLogo from '@assets/tux-logo-vector.svg';
import { useCart } from '@/context/CartContext';
import { NavLink } from './NavLink';

export function Navbar() {
  const [location] = useLocation();
  const [scrolled, setScrolled] = useState(false);
  const { totalItems, setIsCartOpen } = useCart();
  useEffect(() => {
    const handle = () => setScrolled(window.scrollY > 28);
    handle();
    window.addEventListener('scroll', handle, { passive: true });
    return () => window.removeEventListener('scroll', handle);
  }, [location]);
  return (
    <header className={`site-header${location === '/' && !scrolled ? ' hero-top' : ''}`}>
      <div className="shell head">
        <NavLink href="/" className="brand" aria-label="TUX home" data-testid="nav-logo">
          <span className="logo">
            <img src={tuxLogo} alt="" />
          </span>
          <span className="wordmark">
            TUX<small>BURGER</small>
          </span>
        </NavLink>
        <nav className="head-nav" aria-label="Main navigation">
          <NavLink
            href="/menu"
            className="menu-nav"
            aria-current={
              location.startsWith('/menu') || location.startsWith('/order-now') ? 'page' : undefined
            }
          >
            Menu
          </NavLink>
          <NavLink href="/track-order" aria-label="Track order">
            <ReceiptText size={22} />
            <span className="desktop-label">Track order</span>
          </NavLink>
          <NavLink href="/account" aria-label="My account">
            <UserRound size={22} />
            <span className="desktop-label">My account</span>
          </NavLink>
          <button
            type="button"
            className="outline head-cart"
            aria-label="Cart"
            onClick={() => setIsCartOpen(true)}
          >
            <ShoppingBag size={20} /> Bag <span>{totalItems}</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
