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
        <p>
          TUX Burger operates this website. This policy explains how we handle your information when
          you browse our menu, order food or use your account.
        </p>
      </header>
      <section>
        <h2>Information we collect</h2>
        <p>
          To take an order, we need your name, contact number, selected items and extras,
          quantities, pickup or delivery choice, totals and preferred payment method, including
          split-payment amounts. We also receive any order notes you choose to provide. We keep the
          order number, status, receipt and payment information recorded by the restaurant. The Menu
          does not ask for your banking password, card number or one-time payment codes.
        </p>
        <p>
          When customer accounts are available, creating one also requires an email address and
          sign-in information. You can save delivery addresses, including street address, building
          number, apartment number, landmark or additional details and map coordinates. Pickup can
          be ordered as a guest without creating an account.
        </p>
      </section>
      <section>
        <h2>How we use your information</h2>
        <p>
          We use this information to prepare and fulfill orders, contact you about your order,
          provide order tracking and receipts, maintain your account and saved addresses, and keep
          accurate restaurant and payment records. Network and request information, including a
          hashed network identifier, helps us protect ordering from abuse and duplicate requests.
          The Menu does not use Google account information for advertising or marketing.
        </p>
        <p>
          Delivery, when available, requires an account and uses your saved location to check
          whether we can deliver and calculate the delivery fee. Authorized restaurant staff and
          owners can see relevant order and contact details for their work.
        </p>
      </section>
      <section>
        <h2>Sign in with Google</h2>
        <p>
          When this optional sign-in method is available and you select it, Google and our
          authentication provider, Supabase, exchange basic identity information to verify your
          sign-in. This may include your Google account identifier, email address, name and profile
          picture, held as authentication metadata. TUX uses this identity to establish your account
          session. We ask separately for your customer name and contact number; we do not request
          access to your Gmail, Drive, contacts or other Google content.
        </p>
        <p>
          Account identity and relevant sign-in/session data are stored by Supabase and your
          authenticated browser session. We do not use Google identity information to match guest
          orders by phone number. You can revoke TUX's Google connection in your Google account
          settings; this does not automatically erase TUX order or account records. To request
          deletion of those records, contact us below.
        </p>
      </section>
      <section>
        <h2>Location and delivery addresses</h2>
        <p>
          Location detection is optional. It runs when you request it and your browser allows it.
          You can choose a point on the map instead, update your address details and save the
          location for delivery. If the Geoapify map service is enabled, your location coordinates
          or requested map tiles and normal network information are sent to it to find an address or
          show the map. We do not include your name, phone number or account identifier in those map
          requests.
        </p>
      </section>
      <section>
        <h2>Services that help us operate</h2>
        <ul>
          <li>
            <strong>Vercel</strong> hosts the Menu website. Hosting and security systems may process
            connection and request information.
          </li>
          <li>
            <strong>Supabase</strong> provides our backend, storage and customer authentication.
          </li>
          <li>
            <strong>Google</strong> handles the optional sign-in described above, when enabled.
          </li>
          <li>
            <strong>Brevo</strong>, when configured, would deliver account emails such as
            confirmation and password recovery links, using your email address and the message
            content.
          </li>
          <li>
            <strong>Geoapify</strong>, when configured, provides optional address lookup and map
            tiles.
          </li>
        </ul>
        <p>
          Information may be processed by these services outside Egypt. Contacting TUX through a
          separate link (such as WhatsApp or a map/directions service) opens that service and is
          subject to its own privacy practices. We use restaurant information for the purposes
          described here, not to give advertising services access to your Google identity.
        </p>
      </section>
      <section>
        <h2>Browser storage and records</h2>
        <p>
          Your browser stores your cart and information needed to recover an interrupted checkout,
          which may include the order details and contact information you entered. It also stores
          guest order-tracking information and, if you sign in, your account session. On a shared
          device, sign out after using your account and keep guest tracking links private. Clearing
          site data removes those local details and may prevent recovery of a pending order or guest
          tracking. It does not delete records already held by the restaurant.
        </p>
        <p>
          Order records may remain after an address is changed or removed because past orders retain
          their original details. Account information, operational records and backups are subject
          to different retention needs. We do not specify an automatic deletion deadline in this
          notice; ask us about the retention and deletion of your particular records.
        </p>
      </section>
      <section className="privacy-contact">
        <h2>Your privacy choices</h2>
        <p>
          Use My Account, when available, to correct your name or contact number, change your
          password, and edit or remove saved addresses. You can ask us about access to, correction
          or deletion of your personal information, restriction or objection to use, withdrawal of
          consent, or a copy of your information. Requests may require identity verification and
          some order or payment records may need to be retained.
        </p>
        <p>
          Contact <a href="mailto:tuxegypt@outlook.com">tuxegypt@outlook.com</a> with your request.
          Please do not send your password, verification codes or private tracking tokens. You can
          also contact Egypt's{' '}
          <a
            href="https://pdpc.gov.eg/en/laws-regulations"
            target="_blank"
            rel="noopener noreferrer"
          >
            Personal Data Protection Center
          </a>{' '}
          about privacy concerns.
        </p>
      </section>
      <NavLink href="/menu" className="privacy-back-link">
        Back to our menu
      </NavLink>
    </main>
  );
}
