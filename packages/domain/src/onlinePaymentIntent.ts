export type OnlinePaymentPreference = 'CASH' | 'INSTAPAY' | 'MIXED';
export interface OnlinePaymentAllocation {
  readonly method: 'CASH' | 'INSTAPAY';
  readonly amountMinor: number;
}
export interface OnlinePaymentIntent {
  readonly requestedTotalMinor: number;
  readonly paymentAllocations: readonly OnlinePaymentAllocation[];
}
export interface RequestedOnlinePaymentIntent extends OnlinePaymentIntent {
  readonly paymentPreference: OnlinePaymentPreference;
}
export function parseOnlinePaymentIntent(
  total: unknown,
  allocations: unknown,
  preference: unknown,
): OnlinePaymentIntent | null {
  if (
    (total === undefined || total === null) &&
    (allocations === undefined || allocations === null)
  )
    return null;
  if (
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    !Array.isArray(allocations)
  )
    throw new Error('Invalid online payment intent.');
  const parsed = allocations.map((value): OnlinePaymentAllocation => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('Invalid online payment allocation.');
    const { method, amountMinor } = value as Record<string, unknown>;
    if (
      (method !== 'CASH' && method !== 'INSTAPAY') ||
      typeof amountMinor !== 'number' ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0
    )
      throw new Error('Invalid online payment allocation.');
    return { method, amountMinor };
  });
  const methods = new Set(parsed.map((part) => part.method));
  const sum = parsed.reduce((acc, part) => acc + part.amountMinor, 0);
  if (
    methods.size !== parsed.length ||
    !Number.isSafeInteger(sum) ||
    sum !== total ||
    !(
      (preference === 'MIXED' && methods.size === 2) ||
      ((preference === 'CASH' || preference === 'INSTAPAY') &&
        methods.size === 1 &&
        methods.has(preference))
    )
  )
    throw new Error('Online payment allocation must exactly match the requested total and method.');
  return { requestedTotalMinor: total, paymentAllocations: parsed };
}
export function parseRequestedOnlinePaymentIntent(value: unknown): RequestedOnlinePaymentIntent {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid requested online payment intent.');
  const source = value as Record<string, unknown>;
  const preference = source.paymentPreference;
  if (preference !== 'CASH' && preference !== 'INSTAPAY' && preference !== 'MIXED')
    throw new Error('Invalid requested payment preference.');
  const intent = parseOnlinePaymentIntent(
    source.requestedTotalMinor,
    source.paymentAllocations,
    preference,
  );
  if (intent === null) throw new Error('Missing requested online payment intent.');
  return { ...intent, paymentPreference: preference };
}
