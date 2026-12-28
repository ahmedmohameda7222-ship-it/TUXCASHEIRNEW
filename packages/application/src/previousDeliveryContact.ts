import {
  instant,
  normalizeEgyptianPhone,
  parseEntityId,
  type CustomerContact,
  type OrderSnapshot,
  type ShopId,
} from '@tux/domain';

/** A successful response, even no-match or ambiguous, is authoritative. Never
 * substitute a cached contact after a denial, ambiguous result or bad payload. */
export async function readPreviousDeliveryContact(
  response: Response,
  shopId: ShopId,
  phone: string,
): Promise<CustomerContact | null> {
  if (!response.ok) return null;
  const raw: unknown = await response.json();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (row.status !== 'MATCH') return null;
  const contact = row.contact;
  if (!contact || typeof contact !== 'object' || Array.isArray(contact)) return null;
  const c = contact as Record<string, unknown>;
  if (
    c.shopId !== shopId ||
    c.normalizedPhone !== phone ||
    !normalizeEgyptianPhone(phone).valid ||
    typeof c.id !== 'string' ||
    typeof c.name !== 'string' ||
    !c.name.trim() ||
    c.name.length > 200 ||
    typeof c.latestAddress !== 'string' ||
    !c.latestAddress.trim() ||
    c.latestAddress.length > 500 ||
    typeof c.lastOrderAt !== 'string' ||
    c.latestZoneId !== null
  )
    return null;
  try {
    return {
      id: parseEntityId<CustomerContact['id']>(c.id),
      shopId,
      normalizedPhone: phone,
      displayPhone: phone,
      name: c.name,
      latestAddress: c.latestAddress,
      latestZoneId: null,
      lastOrderAt: instant(new Date(c.lastOrderAt)),
    };
  } catch {
    return null;
  }
}

/** Local fallback uses completed POS delivery SNAPSHOTS only, never the
 * mutable phone-directory row or any saved Menu account profile/address. */
export function previousDeliveryContactFromVerifiedOrders(
  orders: readonly OrderSnapshot[],
  shopId: ShopId,
  phone: string,
): CustomerContact | null {
  if (
    !normalizeEgyptianPhone(phone).valid ||
    normalizeEgyptianPhone(phone).normalizedPhone !== phone
  )
    return null;
  const candidates = orders
    .filter(
      (o) =>
        o.shopId === shopId &&
        o.source === 'POS' &&
        o.status === 'DONE' &&
        o.fulfillment.behavior === 'DELIVERY' &&
        o.fulfillment.delivery.normalizedPhone === phone &&
        o.fulfillment.delivery.customerContactId !== null &&
        o.fulfillment.delivery.customerName.trim() &&
        o.fulfillment.delivery.address.trim(),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const first = candidates[0];
  if (!first || first.fulfillment.behavior !== 'DELIVERY') return null;
  const delivery = first.fulfillment.delivery;
  if (!delivery.customerContactId) return null;
  if (
    candidates.some(
      (o) =>
        o.fulfillment.behavior !== 'DELIVERY' ||
        o.fulfillment.delivery.customerName.trim().toLowerCase() !==
          delivery.customerName.trim().toLowerCase() ||
        o.fulfillment.delivery.address.trim().toLowerCase() !==
          delivery.address.trim().toLowerCase(),
    )
  )
    return null;
  return {
    id: delivery.customerContactId,
    shopId,
    normalizedPhone: phone,
    displayPhone: phone,
    name: delivery.customerName,
    latestAddress: delivery.address,
    latestZoneId: null,
    lastOrderAt: first.createdAt,
  };
}
