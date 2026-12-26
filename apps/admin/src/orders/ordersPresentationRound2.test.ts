import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const directory = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(directory, file), 'utf8');

describe('orders Round 2 presentation', () => {
  it('keeps internal revisions, reason versions, raw micros, and nested h1 out of order detail', () => {
    const detail = read('OrderDetailPage.tsx');

    expect(detail).not.toContain('<h1');
    expect(detail).not.toContain('operationalRevision');
    expect(detail).not.toContain('configurationVersion');
    expect(detail).not.toContain('quantityDeltaMicros}');
    expect(detail).not.toContain('reservedDeltaMicros}');
  });

  it('has a read-only inspector and no dead action mutation wiring', () => {
    const page = read('OrdersPage.tsx');
    const detail = read('OrderDetailPage.tsx');
    const hook = read('useOrders.ts');
    expect(page).not.toContain('RefundReturnPage');
    expect(page).not.toContain('CancelOrderSheet');
    expect(detail).not.toContain('admin-order-detail__actions');
    expect(hook).not.toContain('useMutation');
    expect(detail).toContain('financialEvents');
    expect(detail).toContain('inventoryMovements');
  });

  it('uses the approved directly reachable date, status and source filters', () => {
    const page = read('OrdersPage.tsx');

    expect(page).not.toContain('className="admin-orders-filters"');
    for (const label of ['Date range', 'Status', 'Source'])
      expect(page).toContain('<span>' + label + '</span>');
    expect(page).toContain('orderStatusLabel');
    expect(page).toContain('orderSourceLabel');
  });
});
