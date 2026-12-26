import { describe, expect, it } from 'vitest';

import { validReportDateRange } from './reportDateRange';

describe('report range safety', () => {
  it('accepts equal dates and a bounded ascending Cairo calendar range', () => {
    expect(validReportDateRange('2026-10-26', '2026-10-26')).toBe(true);
    expect(validReportDateRange('2026-10-01', '2026-10-26')).toBe(true);
  });

  it('blocks reversed and invalid dates before querying', () => {
    expect(validReportDateRange('2026-10-26', '2026-10-01')).toBe(false);
    expect(validReportDateRange('2026-02-30', '2026-03-01')).toBe(false);
    expect(validReportDateRange('', '2026-10-26')).toBe(false);
  });

  it('blocks a report exceeding the trusted server 730-day budget', () => {
    expect(validReportDateRange('2020-01-01', '2026-10-26')).toBe(false);
  });
});

describe('simple owner calendar periods', () => {
  it('starts Egyptian week on Sunday and month/year at calendar boundaries', async () => {
    const { simpleReportPeriod, cairoReportToday } = await import('./reportDateRange');
    expect(simpleReportPeriod('week', '2026-12-26')).toEqual({
      fromDate: '2026-12-20',
      toDate: '2026-12-26',
    });
    expect(simpleReportPeriod('week', '2026-12-27')).toEqual({
      fromDate: '2026-12-27',
      toDate: '2026-12-27',
    });
    expect(simpleReportPeriod('month', '2026-12-26')).toEqual({
      fromDate: '2026-12-01',
      toDate: '2026-12-26',
    });
    expect(simpleReportPeriod('year', '2026-12-26')).toEqual({
      fromDate: '2026-01-01',
      toDate: '2026-12-26',
    });
    expect(cairoReportToday(new Date('2026-12-26T22:30:00Z'))).toBe('2026-12-27');
  });
});
