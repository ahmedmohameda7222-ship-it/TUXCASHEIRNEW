import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import { CONTACT_PHONE, LOCATION_URL, WHATSAPP_NUMBER } from './constants';
export const menuMoney = (major: number): string =>
  `EGP ${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(major)}`;
// Owner-approved operating hours for this shop; published checkout permission remains authoritative.
export const STORE_HOURS = 'Daily · 3 PM – 3 AM';
export function storeContact(shop: PublicCatalogShopV2 | null) {
  const phone = shop?.phone || CONTACT_PHONE;
  const address = shop?.address || 'El-Saada St – Zahraa El-Maadi, Cairo';
  const directions =
    shop?.latitude != null && shop.longitude != null
      ? `https://www.google.com/maps/search/?api=1&query=${shop.latitude},${shop.longitude}`
      : LOCATION_URL;
  const digits = phone.replace(/\D/g, '');
  const whatsapp = /^01\d{9}$/.test(digits) ? `20${digits.slice(1)}` : digits || WHATSAPP_NUMBER;
  const displayPhone = /^\+20\d{10}$/.test(phone)
    ? phone.replace(/^(\+20)(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3 $4')
    : phone;
  return { phone, displayPhone, address, directions, whatsapp };
}
