const moneyFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

export function formatEgp(minor: number | bigint): string {
  if (typeof minor === 'number' && !Number.isSafeInteger(minor))
    throw new Error('invalid_money_amount');
  const value = BigInt(minor);
  const magnitude = value < 0n ? -value : value;
  return `EGP ${value < 0n ? '-' : ''}${moneyFormatter.format(magnitude / 100n)}.${String(magnitude % 100n).padStart(2, '0')}`;
}

export function parseEgpMinor(value: string): number {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error('Enter a valid EGP amount, using at most two decimal places.');
  const whole = BigInt(match[2]!);
  const fraction = BigInt((match[3] ?? '').padEnd(2, '0') || '0');
  const cents = (whole * 100n + fraction) * (match[1] === '-' ? -1n : 1n);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER) || cents < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('Amount is too large.');
  }
  return Number(cents);
}
