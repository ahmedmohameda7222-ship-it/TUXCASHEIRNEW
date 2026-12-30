import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useMenu } from '@/context/MenuContext';
import {
  CHECKING_MENU_AVAILABILITY,
  fulfillmentStatus,
  orderingStatus,
  storeContact,
} from '@/lib/menu-presentation';
import { OpeningHours } from './OpeningHours';
export function RestaurantInfo() {
  const { shop, checkoutPolicy, loading, error } = useMenu();
  const contact = storeContact(shop);
  const checking = loading || error === CHECKING_MENU_AVAILABILITY;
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
            <div
              className={`status-label${!checkoutPolicy || loading ? ' unknown' : checkoutPolicy.available ? '' : ' closed'}`}
            >
              {orderingStatus(checkoutPolicy, shop, loading, error)}
            </div>
            <h3>Location</h3>
            <p>{contact.address ?? (loading ? 'Loading location…' : 'Location unavailable')}</p>
            <h3>Opening hours</h3>
            <OpeningHours shop={shop} loading={loading} />
            <h3>Pickup & delivery</h3>
            <p>{fulfillmentStatus(checkoutPolicy, checking)}</p>
            <div className="store-links">
              {contact.directions && (
                <a
                  className="outline"
                  href={contact.directions}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Find us on Google Maps
                </a>
              )}
              {contact.phone && (
                <a className="outline" href={`tel:${contact.phone}`}>
                  Contact · {contact.displayPhone}
                </a>
              )}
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
