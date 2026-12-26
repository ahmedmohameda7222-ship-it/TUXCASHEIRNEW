export type FinanceRange = 'day' | 'week' | 'month' | 'year' | 'lifetime';
export function cairoToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map((k) => parts.find((p) => p.type === k)?.value).join('-');
}
export function rangeForPeriod(period: FinanceRange, date: string) {
  const d = new Date(date + 'T00:00:00Z');
  const iso = (v: Date) => v.toISOString().slice(0, 10);
  const start = new Date(d),
    end = new Date(d);
  if (period === 'week') {
    start.setUTCDate(d.getUTCDate() - d.getUTCDay());
    end.setUTCDate(d.getUTCDate() + 6 - d.getUTCDay());
  }
  if (period === 'month') {
    start.setUTCDate(1);
    end.setUTCMonth(d.getUTCMonth() + 1, 0);
  }
  if (period === 'year') {
    start.setUTCMonth(0, 1);
    end.setUTCMonth(11, 31);
  }
  // Lifetime aggregates are server-authoritative; keep the accompanying history bounded.
  if (period === 'lifetime') start.setUTCDate(d.getUTCDate() - 30);
  return { startDate: iso(start), endDate: iso(end) };
}
