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
        <p>
          This online menu is operated by TUX Burger. These terms explain how to place an order and
          get help with your purchase.
        </p>
      </header>
      <section>
        <h2>Orders and availability</h2>
        <p>
          Use our website to browse the menu and choose your items and available extras. Review your
          order, contact name and number, selected fulfillment method and the total before
          submitting. Please provide accurate contact information so the restaurant can reach you
          about your order.
        </p>
        <p>
          Submitting an online order sends a request to the restaurant for confirmation. The order
          number and submitted status do not mean the restaurant has accepted or prepared your
          order. Availability depends on opening hours, current stock and ordering status. Check{' '}
          <NavLink href="/track-order">Track order</NavLink> for updates. If the restaurant cannot
          accept an order, its status will show that outcome.
        </p>
      </section>
      <section>
        <h2>Prices and payments</h2>
        <p>
          Prices and totals are displayed in Egyptian pounds (EGP). The total reflects the selected
          items, extras and any displayed delivery fee when delivery is available. If the restaurant
          updates the total before submission, check the updated amount before confirming it.
        </p>
        <p>
          Choose from the payment methods available at checkout, such as Cash, InstaPay or split
          payment. This selection records how you intend to pay; the website does not collect
          payment online. Payment is made at pickup, or upon delivery when that option is available.
          The restaurant records the actual payment.
        </p>
      </section>
      <section>
        <h2>Pickup and delivery</h2>
        <p>
          Pickup is the currently supported public ordering option. Wait until your order shows
          Ready for pickup, then have your order number available when collecting it. The homepage
          contains our location, opening hours and contact details.
        </p>
        <p>
          Delivery is not currently offered through the public Menu. When it becomes available, an
          account and an eligible delivery address will be needed, with the delivery fee shown
          before submission. Guest orders are pickup only.
        </p>
      </section>
      <section>
        <h2>Menu information and dietary needs</h2>
        <p>
          Product images help illustrate menu items. Review the item description and any extra
          choices. If you have an allergy or specific dietary need, contact the restaurant before
          placing an order to check suitability; do not rely on product photographs alone to
          identify ingredients.
        </p>
      </section>
      <section>
        <h2>Changes, cancellations and order problems</h2>
        <p>
          If you would like to change or cancel an order, request a refund, or if you receive the
          wrong item or have a concern about your food or payment, contact the restaurant promptly
          with your order number. Do not send private order-tracking tokens, passwords or
          verification codes. The restaurant reviews cancellation and refund requests individually,
          taking the order status and circumstances into account. If an order was submitted and the
          connection failed, use the existing retry or tracking option rather than placing another
          order immediately.
        </p>
        <p>
          Keep your receipt or ask the restaurant for a record of your purchase. These terms do not
          take away rights or remedies you may have under applicable consumer protection law. If you
          cannot resolve a purchase concern with us, you can contact Egypt's{' '}
          <a
            href="https://cpa.gov.eg/en-us/Complaints/How-to-submit-a-complaint"
            target="_blank"
            rel="noopener noreferrer"
          >
            Consumer Protection Agency
          </a>
          .
        </p>
      </section>
      <section>
        <h2>Accounts and privacy</h2>
        <p>
          As account features become available, you may use an account to see your own order history
          and save address details. Keep login credentials and guest tracking information private,
          and sign out on shared devices. Please use the service for genuine orders and do not
          submit false requests, interfere with ordering, or attempt to access another customer's
          account or private order details.
        </p>
        <p>
          For information about customer data, optional sign-in services, browser storage and
          privacy requests, read our <NavLink href="/privacy">Privacy policy</NavLink>.
        </p>
      </section>
      <section className="privacy-contact">
        <h2>Contact TUX Burger</h2>
        <p>
          For questions about these terms or an order, use our restaurant contact links or email{' '}
          <a href="mailto:tuxegypt@outlook.com">tuxegypt@outlook.com</a>.
        </p>
      </section>
      <NavLink href="/menu" className="privacy-back-link">
        Back to our menu
      </NavLink>
    </main>
  );
}
