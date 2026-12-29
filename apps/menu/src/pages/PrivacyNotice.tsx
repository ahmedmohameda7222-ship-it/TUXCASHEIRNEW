import { useEffect } from 'react';
import { NavLink } from '@/components/NavLink';
import './privacyNotice.css';

// Release only after the owner has reviewed the notice and its operational
// commitments (see docs/MENU-PRIVACY-NOTICE-REVIEW.md).
export default function PrivacyNotice() {
  useEffect(() => {
    const previous = document.title;
    document.title = 'Privacy policy | TUX Burger';
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <main className="shell privacy-notice">
      <header className="privacy-notice-heading">
        <p className="privacy-notice-eyebrow">TUX Burger</p>
        <h1>Privacy policy</h1>
        <p>TUX Burger operates this website. Here is how we handle your information.</p>
      </header>
      <section>
        <h2>Information we collect and use</h2>
        <p>
          We use your name, contact number, items, quantities, totals, notes, fulfillment choice,
          payment method and split amounts to prepare orders, contact you, provide tracking and
          receipts, and keep accurate restaurant and payment records. We do not ask for bank
          passwords, card numbers or payment codes.
        </p>
        <p>
          When accounts are enabled, we use your email and sign-in information. You may save your
          address, building, apartment, directions and map coordinates. Delivery, when available,
          uses these details to check availability and calculate the fee. Pickup is available to
          guests. Request and hashed network information help prevent abuse and duplicate orders.
        </p>
      </section>
      <section>
        <h2>Sign in with Google</h2>
        <p>
          When enabled and selected, Google and Supabase exchange your Google account identifier,
          email, name and profile picture, if provided, to authenticate you. Supabase and your
          browser session store relevant sign-in data. TUX requests your contact name and number
          separately. We do not access Gmail, Drive or Google contacts, use Google data for
          advertising, or link guest orders by phone.
        </p>
        <p>
          You can revoke access in your Google account settings. This does not erase TUX records;
          contact us for deletion.
        </p>
      </section>
      <section>
        <h2>Who processes your data</h2>
        <p>
          Authorized TUX staff use relevant details for orders. Vercel hosts the website; Supabase
          handles storage and authentication; Brevo, when configured, sends account emails; Google
          handles optional sign-in. These services may process information outside Egypt.
        </p>
        <p>
          Location detection is optional and requires permission. You can select a map point and
          edit your address. When enabled, Geoapify receives coordinates or map tile requests and
          network information, not your name, phone or account identifier. External services such as
          WhatsApp have their own privacy policies.
        </p>
      </section>
      <section>
        <h2>Storage and retention</h2>
        <p>
          Your browser stores your cart, pending checkout details, guest tracking information and
          account session. Sign out on shared devices. Clearing browser data can remove tracking or
          recovery details but does not erase restaurant records. Former addresses may remain on
          historical orders; retention depends on operational, accounting and backup needs. Contact
          us about your records.
        </p>
      </section>
      <section className="privacy-contact">
        <h2>Your privacy choices</h2>
        <p>
          Use My Account to edit contact details and saved addresses when available. You can request
          access, correction, a copy, deletion, restriction or objection, or withdraw consent.
          Identity verification and retention of necessary records may apply.
        </p>
        <p>
          Email <a href="mailto:tuxegypt@outlook.com">tuxegypt@outlook.com</a> without passwords,
          verification codes or private tracking tokens. You also have the right to raise privacy
          concerns with Egypt's{' '}
          <a
            href="https://pdpc.gov.eg/en/laws-regulations"
            target="_blank"
            rel="noopener noreferrer"
          >
            Personal Data Protection Center
          </a>
          .
        </p>
      </section>
      <NavLink href="/menu" className="privacy-back-link">
        Back to our menu
      </NavLink>
    </main>
  );
}
