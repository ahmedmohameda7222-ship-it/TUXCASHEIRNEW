import {
  ZERO_MONEY,
  type CustomerContact,
  type OrderDraft,
  type OperationsConfigurationSnapshot,
} from '@tux/domain';

export type DeliveryContactSuggestion = Readonly<{
  intent: string;
  phone: string;
  contact: CustomerContact;
}>;

export function matchesDeliverySuggestion(
  draft: OrderDraft,
  suggestion: DeliveryContactSuggestion,
): boolean {
  return (
    draft.checkoutIntentKey === suggestion.intent &&
    draft.shopId === suggestion.contact.shopId &&
    draft.delivery.normalizedPhone === suggestion.phone &&
    suggestion.contact.normalizedPhone === suggestion.phone
  );
}

/** Contact matching is only a staff-confirmed convenience, never account identity. */
export function applyDeliveryContactSuggestion(
  draft: OrderDraft,
  suggestion: DeliveryContactSuggestion,
  configuration: OperationsConfigurationSnapshot,
): OrderDraft {
  if (!matchesDeliverySuggestion(draft, suggestion)) return draft;
  if (configuration.orderTypes.find((t) => t.id === draft.orderTypeId)?.behavior !== 'DELIVERY')
    return draft;
  const contact = suggestion.contact;
  // Preserve any manually entered details, even if lookup completed earlier.
  const next = {
    ...draft,
    delivery: {
      ...draft.delivery,
      customerName: draft.delivery.customerName.trim() ? draft.delivery.customerName : contact.name,
      ...(draft.delivery.address.trim()
        ? {}
        : {
            location: null,
            zoneId: null,
            zoneLabel: '',
            configuredFeeMinor: ZERO_MONEY,
            finalFeeMinor: ZERO_MONEY,
          }),
      address: draft.delivery.address.trim()
        ? draft.delivery.address
        : (contact.latestAddress ?? ''),
    },
  };
  // Zone selection is intentionally manual: a previously used zone/fee is not evidence that the current address matches.
  return next;
}
