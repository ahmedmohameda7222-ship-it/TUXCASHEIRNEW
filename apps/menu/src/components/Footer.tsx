import { useLocation } from 'wouter';
import { NavLink } from './NavLink';
import { useMenu } from '@/context/MenuContext';
import { STORE_HOURS, storeContact } from '@/lib/menu-presentation';
export function Footer() {
  const [location] = useLocation();
  const { shop, checkoutPolicy } = useMenu();
  const contact = storeContact(shop);
  const home = location === '/';
  return (
    <footer className="footer">
      <div className={`shell footer-layout${home ? ' home-footer' : ''}`}>
        <div>
          <strong>TUX BURGER</strong>
          {!home && (
            <p>
              {checkoutPolicy?.available && checkoutPolicy.orderTypes.includes('Delivery')
                ? 'Pickup & account delivery'
                : 'Pickup orders only'}
            </p>
          )}
        </div>
        {!home && (
          <>
            <div>
              <p>{contact.address}</p>
              <p>{STORE_HOURS}</p>
            </div>
            <div className="footer-links">
              <a
                href={`https://wa.me/${contact.whatsapp}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                WhatsApp
              </a>
              <a href={`tel:${contact.phone}`}>Call us</a>
              <a href={contact.directions} target="_blank" rel="noopener noreferrer">
                Location
              </a>
            </div>
          </>
        )}
        <div className="copyright privacy-footer-meta">
          <NavLink href="/privacy" aria-current={location === '/privacy' ? 'page' : undefined}>
            Privacy policy
          </NavLink>
          <NavLink href="/terms" aria-current={location === '/terms' ? 'page' : undefined}>
            Terms of service
          </NavLink>
          <span>© TUX</span>
        </div>
      </div>
    </footer>
  );
}
