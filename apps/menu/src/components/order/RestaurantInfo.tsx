import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useMenu } from '@/context/MenuContext';
import { STORE_HOURS, storeContact } from '@/lib/menu-presentation';
export function RestaurantInfo() {
  const { shop, checkoutPolicy } = useMenu();
  const contact = storeContact(shop);
  const delivery =
    checkoutPolicy?.available === true && checkoutPolicy.orderTypes.includes('Delivery');
  const pickup =
    checkoutPolicy?.available === true && checkoutPolicy.orderTypes.includes('Pick up');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open || !ref.current) return;
    const d = ref.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scroll = document.documentElement.style.overflow;
    d.showModal();
    document.documentElement.style.overflow = 'hidden';
    return () => {
      if (d.open) d.close();
      document.documentElement.style.overflow = scroll;
      previous?.focus();
    };
  }, [open]);
  return (
    <>
      <button type="button" className="restaurant-info" onClick={() => setOpen(true)}>
        Restaurant info →
      </button>
      {open && (
        <dialog
          ref={ref}
          className="menu-dialog info-dialog"
          aria-label="Restaurant information"
          onCancel={(e) => {
            e.preventDefault();
            setOpen(false);
          }}
        >
          <div className="menu-modal-head">
            <h2>Restaurant information</h2>
            <button
              className="icon"
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close dialog"
            >
              <X />
            </button>
          </div>
          <div className="menu-modal-body">
            <div className={`status-label${checkoutPolicy?.available ? '' : ' closed'}`}>
              {pickup
                ? delivery
                  ? 'Accepting pickup and delivery orders'
                  : 'Accepting pickup orders'
                : delivery
                  ? 'Accepting delivery orders'
                  : 'Pickup currently unavailable'}
            </div>
            <h3>Location</h3>
            <p>{contact.address}</p>
            <h3>Opening hours</h3>
            <p>{STORE_HOURS}</p>
            <h3>Pickup & delivery</h3>
            <p>
              {delivery
                ? 'Delivery for account customers'
                : 'Pickup · Delivery currently unavailable'}
            </p>
            <div className="store-links">
              <a
                className="outline"
                href={contact.directions}
                target="_blank"
                rel="noopener noreferrer"
              >
                Find us on Google Maps
              </a>
              <a className="outline" href={`tel:${contact.phone}`}>
                Contact TUX · {contact.phone}
              </a>
            </div>
          </div>
          <div className="menu-modal-foot">
            <button type="button" className="primary" onClick={() => setOpen(false)}>
              Back
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
