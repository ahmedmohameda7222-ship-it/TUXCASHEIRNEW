import { renderToStaticMarkup } from 'react-dom/server';
import { moneyMinor } from '@tux/domain';
import { describe, expect, it } from 'vitest';
import { EndDayVariance } from './EndDayFlow';

describe('End Day signed variance display', () => {
  it.each([
    [-100, 'negative', 'Shortfall', '-EGP 1.00'],
    [100, 'positive', 'Surplus', '+EGP 1.00'],
    [0, 'neutral', 'Matched', 'EGP 0.00'],
  ] as const)('shows %i minor units unambiguously', (minor, tone, label, amount) => {
    const badge = renderToStaticMarkup(<EndDayVariance value={moneyMinor(minor)} />);
    const detail = renderToStaticMarkup(<EndDayVariance value={moneyMinor(minor)} amount />);
    expect(badge).toContain(`data-variance="${tone}"`);
    expect(badge).toContain(label);
    expect(detail).toContain(`data-variance="${tone}"`);
    expect(detail).toContain(amount);
  });
});
