import { useLocation } from 'wouter';
import { NavLink } from './NavLink';
import { useMenu } from '@/context/MenuContext';
import { orderingStatus, storeContact } from '@/lib/menu-presentation';
import { OpeningHours } from './order/OpeningHours';

export function Footer() {
  const [location] = useLocation();
  const { shop, checkoutPolicy, loading, error } = useMenu();
  const contact = storeContact(shop);
  return (
    <footer className="footer">
      <div className="shell footer-layout">
        <div>
          <strong>{contact.name}</strong>
          <p>{orderingStatus(checkoutPolicy, shop, loading, error)}</p>
          {contact.address && <p>{contact.address}</p>}
          <div className="footer-links">
            {contact.whatsapp && (
              <a
                href={`https://wa.me/${contact.whatsapp}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                WhatsApp
              </a>
            )}
            {contact.phone && <a href={`tel:${contact.phone}`}>Call us</a>}
            {contact.directions && (
              <a href={contact.directions} target="_blank" rel="noopener noreferrer">
                Location
              </a>
            )}
          </div>
        </div>
        <section id="footer-opening-hours" aria-label="Restaurant opening hours">
          <h2>Opening hours</h2>
          <OpeningHours shop={shop} loading={loading} />
        </section>
        <div className="copyright privacy-footer-meta">
          <NavLink href="/privacy" aria-current={location === '/privacy' ? 'page' : undefined}>
            Privacy policy
          </NavLink>
          <NavLink href="/terms" aria-current={location === '/terms' ? 'page' : undefined}>
            Terms of service
          </NavLink>
          <span>© {contact.name}</span>
        </div>
      </div>
    </footer>
  );
}
