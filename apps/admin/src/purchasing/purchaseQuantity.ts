/** Parse exact positive business quantities without IEEE-754 rounding. */
function parseFixed(value: string, decimals: number, allowZero: boolean): number | null {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return null;
  const [whole, fractional = ''] = trimmed.split('.');
  if (fractional.length > decimals) return null;
  const factor = 10n ** BigInt(decimals);
  const parsed = BigInt(whole ?? '0') * factor + BigInt(fractional.padEnd(decimals, '0') || '0');
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER) || (!allowZero && parsed === 0n)) return null;
  return Number(parsed);
}

export function parsePurchaseDecimalMicros(value: string): number | null {
  return parseFixed(value, 6, false);
}

export function parsePurchaseMoneyMinor(value: string): number | null {
  return parseFixed(value, 2, true);
}

export function formatPurchaseMicros(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid_micros');
  const n = BigInt(value);
  const whole = n / 1_000_000n;
  const fractional = String(n % 1_000_000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return fractional ? `${whole}.${fractional}` : String(whole);
}

/** Format minor EGP units exactly, including large safe-integer values. */
export function formatPurchaseMoneyMinor(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error('invalid_money_minor');
  const value = BigInt(minor);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}
