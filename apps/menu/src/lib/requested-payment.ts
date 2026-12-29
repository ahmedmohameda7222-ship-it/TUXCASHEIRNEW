import type {
  OnlineOrderPaymentAllocationV1,
  OnlineOrderPaymentPreferenceV1,
} from '@tux/order-intake-contracts';
import { normalizeEgyptianPhone } from '@tux/domain';

export function normalizeArabicDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (digit) => {
    const point = digit.charCodeAt(0);
    return String(point >= 0x06f0 ? point - 0x06f0 : point - 0x0660);
  });
}

export function checkoutContactNumber(value: string): string | null {
  const number = normalizeEgyptianPhone(normalizeArabicDigits(value));
  return number.valid ? number.normalizedPhone : null;
}

// Parse EGP from the text field without floating-point multiplication,
// rounding, scientific notation, signs, or ambiguous grouping separators.
export function parseEgpMinor(raw: string): number | null {
  const text = normalizeArabicDigits(raw.trim()).replace('٫', '.');
  if (text.length > 20 || !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const minor = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0'));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

export type SplitPaymentDraft = {
  method: 'CASH' | 'INSTAPAY';
  value: string;
};

/** Keep the last edited field verbatim and derive the counterpart from the
 * current canonical total. Never round a fractional piastre or invent a split
 * when the quote is missing or the edited amount exceeds the total. The endpoints
 * are displayed accurately, but are still invalid for mixed payment. */
export function resolveSplitPaymentInputs(
  totalMinor: number | null,
  draft: SplitPaymentDraft | null,
): { cash: string; instaPay: string } {
  if (!draft) return { cash: '', instaPay: '' };
  const entered = parseEgpMinor(draft.value);
  let complement = '';
  if (
    totalMinor !== null &&
    Number.isSafeInteger(totalMinor) &&
    totalMinor > 0 &&
    entered !== null &&
    entered >= 0 &&
    entered <= totalMinor
  ) {
    const minor = BigInt(totalMinor) - BigInt(entered);
    const whole = (minor / 100n).toString();
    const fraction = (minor % 100n).toString().padStart(2, '0').replace(/0+$/, '');
    complement = fraction ? whole + '.' + fraction : whole;
  }
  return draft.method === 'CASH'
    ? { cash: draft.value, instaPay: complement }
    : { cash: complement, instaPay: draft.value };
}

export function buildRequestedPaymentAllocations(
  preference: OnlineOrderPaymentPreferenceV1 | null,
  totalMinor: number | null,
  cashInput: string,
  instaPayInput: string,
): OnlineOrderPaymentAllocationV1[] | null {
  if (
    preference === null ||
    totalMinor === null ||
    !Number.isSafeInteger(totalMinor) ||
    totalMinor <= 0
  )
    return null;
  if (preference !== 'MIXED') return [{ method: preference, amountMinor: totalMinor }];
  const cash = parseEgpMinor(cashInput);
  const instaPay = parseEgpMinor(instaPayInput);
  if (
    cash === null ||
    instaPay === null ||
    cash <= 0 ||
    instaPay <= 0 ||
    BigInt(cash) + BigInt(instaPay) !== BigInt(totalMinor)
  )
    return null;
  return [
    { method: 'CASH', amountMinor: cash },
    { method: 'INSTAPAY', amountMinor: instaPay },
  ];
}
