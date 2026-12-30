import {
  applyDeliveryZone,
  selectPosDeliveryZone,
  ZERO_MONEY,
  type DeliveryLocation,
  type DeliveryZone,
  type OrderDraft,
} from '@tux/domain';

export function clearPosLocation(draft: OrderDraft): OrderDraft {
  return {
    ...draft,
    delivery: {
      ...draft.delivery,
      location: null,
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: ZERO_MONEY,
      finalFeeMinor: ZERO_MONEY,
    },
  };
}
export function editPosAddress(draft: OrderDraft, address: string): OrderDraft {
  if (address === draft.delivery.address) return draft;
  const cleared = clearPosLocation(draft);
  return { ...cleared, delivery: { ...cleared.delivery, address } };
}
export function confirmPosLocation(
  draft: OrderDraft,
  zones: readonly DeliveryZone[],
  location: DeliveryLocation,
  address: string,
): OrderDraft {
  if (!address.trim()) return draft;
  const cleared = clearPosLocation(draft);
  const matched = selectPosDeliveryZone(zones, location);
  const located = {
    ...cleared,
    delivery: { ...cleared.delivery, location, address: address.trim() },
  };
  return matched ? applyDeliveryZone(located, matched) : located;
}
export function chooseManualZone(draft: OrderDraft, zone: DeliveryZone): OrderDraft {
  return !draft.delivery.location && zone.active && !zone.customFeeAllowed
    ? applyDeliveryZone(draft, zone)
    : draft;
}
export function chooseCustomZone(
  draft: OrderDraft,
  zones: readonly DeliveryZone[],
  zone: DeliveryZone,
): OrderDraft {
  if (
    !draft.delivery.location ||
    selectPosDeliveryZone(zones, draft.delivery.location) ||
    !zone.active ||
    !zone.customFeeAllowed ||
    zone.boundary
  )
    return draft;
  const applied = applyDeliveryZone(draft, zone);
  return { ...applied, delivery: { ...applied.delivery, finalFeeMinor: ZERO_MONEY } };
}
