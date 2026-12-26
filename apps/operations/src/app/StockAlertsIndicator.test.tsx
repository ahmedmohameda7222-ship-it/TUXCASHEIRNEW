import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OperationsStockAlerts } from '@tux/application';
import { StockAlertsDisclosure } from './StockAlertsIndicator';

const snapshot = {
  verifiedAt: '2026-12-26T14:00:00.000Z',
  items: [
    { id: 'out', name: 'Beef', unitLabel: 'g', availableMicros: 0, status: 'OUT_OF_STOCK' },
    { id: 'low', name: 'Sauce', unitLabel: 'g', availableMicros: 450_000_000, status: 'LOW_STOCK' },
  ],
} as unknown as OperationsStockAlerts;

describe('Operations stock alerts', () => {
  it('distinguishes critical and warning stock with names and exact quantities', () => {
    const html = renderToStaticMarkup(<StockAlertsDisclosure snapshot={snapshot} stale={false} />);
    expect(html).toContain('1 out of stock');
    expect(html).toContain('1 low stock');
    expect(html).toContain('Beef');
    expect(html).toContain('450 g');
    expect(html).toContain('data-severity="critical"');
    expect(html).not.toContain('EGP');
  });
  it('does not present an unverified stock status as healthy', () => {
    const html = renderToStaticMarkup(<StockAlertsDisclosure snapshot={null} stale={true} />);
    expect(html).toContain('Stock status unavailable');
    expect(html).not.toContain('Stock OK');
  });
  it('retains the last known warning with an explicit stale label', () => {
    const html = renderToStaticMarkup(<StockAlertsDisclosure snapshot={snapshot} stale={true} />);
    expect(html).toContain('Last synced stock');
    expect(html).toContain('Beef');
  });
  it('does not clutter the till when the verified list is empty', () => {
    expect(
      renderToStaticMarkup(
        <StockAlertsDisclosure snapshot={{ ...snapshot, items: [] }} stale={false} />,
      ),
    ).toBe('');
  });
});
