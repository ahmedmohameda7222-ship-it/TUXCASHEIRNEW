import type { PaymentMethod } from './catalog.js';
import type { PaymentDraft } from './orderDraft.js';
import { moneyMinor } from './money.js';
import { DomainInvariantError } from './errors.js';
import {
  paymentMethodSupportsChannel,
  paymentMethodAllowedForDeliveryZone,
  type PaymentPreparationContext,
} from './payment.js';
import {
  parseRequestedOnlinePaymentIntent,
  type RequestedOnlinePaymentIntent,
} from './onlinePaymentIntent.js';
export function isOnlineCashOrInstaPay(method: PaymentMethod): boolean {
  if (!method.active || !paymentMethodSupportsChannel(method, 'ONLINE')) return false;
  if (method.logicType === 'CASH') return true;
  if (method.logicType !== 'DIGITAL') return false;
  const integration = method.integrationReference?.trim().toUpperCase() ?? null;
  return integration !== null
    ? integration === 'INSTAPAY'
    : method.displayName.replace(/\s+/g, '').toUpperCase() === 'INSTAPAY';
}
export function requestedOnlinePaymentMethods(
  intent: RequestedOnlinePaymentIntent,
  methods: readonly PaymentMethod[],
  total: number,
  context: PaymentPreparationContext = {},
) {
  const plan = parseRequestedOnlinePaymentIntent(intent);
  if (plan.requestedTotalMinor !== total)
    throw new DomainInvariantError(
      'The customer quote changed. Refresh or reject the request; do not silently change its amount.',
    );
  return plan.paymentAllocations.map((part) => {
    const candidates = methods.filter(
      (m) =>
        isOnlineCashOrInstaPay(m) &&
        paymentMethodAllowedForDeliveryZone(
          m,
          context.deliveryZoneId,
          context.paymentMethodZoneRules,
        ) &&
        (part.method === 'CASH' ? m.logicType === 'CASH' : m.logicType === 'DIGITAL'),
    );
    if (candidates.length !== 1)
      throw new DomainInvariantError(
        'The requested online payment method is unavailable or ambiguous.',
      );
    return { method: candidates[0]!, amountMinor: moneyMinor(part.amountMinor) };
  });
}
/** Only called during explicit worker collection, never acceptance. */
export function defaultOnlinePaymentSettlement(
  intent: RequestedOnlinePaymentIntent,
  methods: readonly PaymentMethod[],
  total: number,
  context: PaymentPreparationContext = {},
): PaymentDraft {
  const parts = requestedOnlinePaymentMethods(intent, methods, total, context);
  if (parts.length === 1) {
    const part = parts[0]!;
    return {
      mode: 'SINGLE',
      methodId: part.method.id,
      cashReceivedMinor: part.method.logicType === 'CASH' ? part.amountMinor : null,
    };
  }
  const [a, b] = parts;
  if (!a || !b) throw new DomainInvariantError('Invalid online split.');
  return {
    mode: 'SPLIT',
    methodAId: a.method.id,
    amountAMinor: a.amountMinor,
    methodBId: b.method.id,
  };
}
