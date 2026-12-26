import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportExportActions } from './ReportExportActions';
const filters = {
  area: 'sales' as const,
  fromDate: '2026-12-01',
  toDate: '2026-12-26',
  source: null,
  shopIds: ['shop'],
  comparePrevious: false,
  offset: 0,
};
describe('Selected report PDF', () => {
  it('exposes only the selected report export, not 22 reports', () => {
    const html = renderToStaticMarkup(
      <ReportExportActions filters={filters} shopId="shop" csrfToken={'a'.repeat(64)} />,
    );
    expect(html).toContain('Download report PDF');
    expect(html).not.toContain('All 22 reports');
    expect(html.match(/<button /g)).toHaveLength(1);
  });
});
describe('export availability', () => {
  it('blocks invalid range and absent authority', () => {
    const invalid = renderToStaticMarkup(
      <ReportExportActions
        filters={{ ...filters, fromDate: '2026-12-30' }}
        shopId="shop"
        csrfToken={'a'.repeat(64)}
      />,
    );
    expect(invalid).toContain('disabled=""');
    const denied = renderToStaticMarkup(
      <ReportExportActions filters={filters} shopId="shop" csrfToken={null} />,
    );
    expect(denied).toContain('disabled=""');
  });
});
