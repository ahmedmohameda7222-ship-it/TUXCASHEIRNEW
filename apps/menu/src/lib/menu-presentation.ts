import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import type { PublishedCheckoutPolicy } from './published-checkout-policy';
import { scheduledOrderingClosure } from './opening-hours';

export const menuMoney = (major: number): string =>
  `EGP ${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(major)}`;

export function storeContact(shop: PublicCatalogShopV2 | null) {
  const address = shop?.address?.trim() || null;
  const rawPhone = shop?.phone?.trim() || '';
  // Published contacts only. Never direct a customer to a stale hard-coded number.
  const digits = rawPhone.replace(/\D/g, '');
  const phone =
    /^[+\d\s()-]+$/.test(rawPhone) && digits.length >= 7 && digits.length <= 15 ? rawPhone : null;
  const directions =
    shop?.latitude != null && shop.longitude != null
      ? `https://www.google.com/maps/search/?api=1&query=${shop.latitude},${shop.longitude}`
      : address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
        : null;
  const mobile = /^01[0125]\d{8}$/.test(digits)
    ? `20${digits.slice(1)}`
    : /^201[0125]\d{8}$/.test(digits)
      ? digits
      : null;
  const whatsapp = phone ? mobile : null;
  const displayPhone =
    phone && /^\+20\d{10}$/.test(phone)
      ? phone.replace(/^(\+20)(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3 $4')
      : phone;
  return {
    name: shop?.displayName?.trim() || 'TUX Burger',
    phone,
    displayPhone,
    address,
    directions,
    whatsapp,
  };
}

export const CHECKING_MENU_AVAILABILITY = 'Checking current menu availability…';

export function orderingStatus(
  policy: PublishedCheckoutPolicy | null,
  shop: PublicCatalogShopV2 | null,
  loading = false,
  error: string | null = null,
  now = new Date(),
): string {
  if (loading || error === CHECKING_MENU_AVAILABILITY) return CHECKING_MENU_AVAILABILITY;
  if (!policy)
    return error
      ? "We couldn't confirm online ordering. Please try again."
      : 'Online ordering is currently unavailable.';
  if (policy.temporaryClosed) return "We're temporarily closed.";
  if (policy.onlineOrdersPaused) return 'Online orders are currently paused.';
  if (!policy.available)
    return scheduledOrderingClosure(shop, now) ?? 'Online ordering is currently unavailable.';
  const pickup = policy.orderTypes.includes('Pick up');
  const delivery = policy.orderTypes.includes('Delivery');
  return pickup
    ? delivery
      ? 'Accepting pickup and delivery orders'
      : 'Accepting pickup orders'
    : delivery
      ? 'Accepting delivery orders'
      : 'Online ordering is currently unavailable.';
}

export function fulfillmentStatus(policy: PublishedCheckoutPolicy | null, loading = false): string {
  if (loading) return 'Checking pickup and delivery availability…';
  if (!policy) return 'Pickup and delivery availability could not be confirmed.';
  if (!policy.available) return 'Pickup and delivery are currently unavailable.';
  if (policy.orderTypes.includes('Delivery'))
    return policy.orderTypes.includes('Pick up')
      ? 'Pickup available. Delivery requires an account.'
      : 'Delivery requires an account.';
  return policy.orderTypes.includes('Pick up')
    ? 'Pickup available. Delivery is currently unavailable.'
    : 'Pickup and delivery are currently unavailable.';
}
