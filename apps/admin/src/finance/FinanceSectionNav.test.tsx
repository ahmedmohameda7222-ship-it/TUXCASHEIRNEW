import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { FinanceSectionNav } from './FinanceSectionNav';

describe('FinanceSectionNav', () => {
  it('only exposes Overview, Expenses and Daily Close, including for owners', () => {
    const html = renderToStaticMarkup(
      <Router ssrPath="/finance/reconciliation">
        <FinanceSectionNav active="reconciliation" canReconcile />
      </Router>,
    );
    expect(html.match(/<a /g)).toHaveLength(3);
    for (const label of ['Overview', 'Expenses', 'Daily Close'])
      expect(html).toContain('>' + label + '</a>');
    expect(html).not.toContain('Advanced finance');
    expect(html).not.toContain('Settlements');
    expect(html).toContain('aria-current="page"');
  });
});
