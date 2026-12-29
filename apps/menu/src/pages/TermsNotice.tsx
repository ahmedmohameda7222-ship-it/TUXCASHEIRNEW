import { useEffect } from 'react';
import { NavLink } from '@/components/NavLink';
import './privacyNotice.css';

// Release only after the owner has reviewed the terms and operational
// commitments (see docs/MENU-TERMS-OWNER-REVIEW.md).
export default function TermsNotice() {
  useEffect(() => {
    const previous = document.title;
    document.title = 'Terms of service | TUX Burger';
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <main className="shell privacy-notice">
      <header className="privacy-notice-heading">
        <p className="privacy-notice-eyebrow">TUX Burger</p>
        <h1>Terms of service</h1>
        <p>This online menu is operated by TUX Burger.</p>
      </header>
      <section>
        <h2>Orders and availability</h2>
        <p>
          Review your items, total and contact details before submitting. Orders are subject to
          restaurant approval, opening hours and availability. A submitted order is not yet
          accepted. Follow updates through <NavLink href="/track-order">Track order</NavLink>. If
          your connection fails, use retry or tracking before placing another order.
        </p>
      </section>
      <section>
        <h2>Prices and payments</h2>
        <p>
          Prices are in EGP. Review any updated total before confirming. Choose Cash, InstaPay or
          split payment where available; the website does not collect payment online. Pay at pickup,
          or on delivery when available.
        </p>
      </section>
      <section>
        <h2>Pickup and delivery</h2>
        <p>
          The public Menu currently supports pickup only. Wait for Ready for pickup and bring your
          order number. When delivery becomes available, it requires an account and eligible
          address; the fee is shown before submission. Guest orders remain pickup only.
        </p>
      </section>
      <section>
        <h2>Food and dietary needs</h2>
        <p>
          Images illustrate our food. Check descriptions and contact us about allergies or dietary
          needs before ordering.
        </p>
      </section>
      <section>
        <h2>Changes, cancellations and order problems</h2>
        <p>
          Food is prepared to order. The restaurant reviews cancellation and refund requests
          individually, especially once preparation has begun. Please contact us promptly with your
          order number about changes, wrong or defective items, or payment concerns. Refunds are not
          automatic. Nothing here limits your applicable consumer rights.
        </p>
      </section>
      <section>
        <h2>Accounts and privacy</h2>
        <p>
          Keep your credentials and private tracking links safe; sign out on shared devices. Use the
          service for genuine orders. See our <NavLink href="/privacy">Privacy policy</NavLink>.
        </p>
      </section>
      <section className="privacy-contact">
        <h2>Contact TUX Burger</h2>
        <p>
          Use our restaurant contacts or email{' '}
          <a href="mailto:tuxegypt@outlook.com">tuxegypt@outlook.com</a>.
        </p>
      </section>
      <NavLink href="/menu" className="privacy-back-link">
        Back to our menu
      </NavLink>
    </main>
  );
}
