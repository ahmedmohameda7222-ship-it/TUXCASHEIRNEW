import { describe, expect, it } from 'vitest';
import type { AdminOfflineConflict } from '@tux/admin-contracts';
import { countAllocations, parseCountMicros } from './OfflineConflictReview';
const conflict: Pick<AdminOfflineConflict, 'inventoryRequirements'> = {
  inventoryRequirements: [
    {
      inventoryItemId: 'a',
      itemName: 'Beef',
      unitLabel: 'kg',
      requiredMicros: 150000,
      candidates: [
        { movementId: 'x', createdAt: '2026-12-26T12:00:00Z', note: null, remainingMicros: 100000 },
        { movementId: 'y', createdAt: '2026-12-26T12:00:00Z', note: null, remainingMicros: 100000 },
      ],
    },
    {
      inventoryItemId: 'b',
      itemName: 'Bun',
      unitLabel: 'piece',
      requiredMicros: 1000000,
      candidates: [
        {
          movementId: 'z',
          createdAt: '2026-12-26T12:00:00Z',
          note: null,
          remainingMicros: 2000000,
        },
      ],
    },
  ],
};
describe('Offline count attribution', () => {
  it('parses exact micros without rounding', () => {
    expect(parseCountMicros('0.000001')).toBe(1);
    expect(parseCountMicros('0.15')).toBe(150000);
    expect(parseCountMicros('2')).toBe(2000000);
    for (const v of ['0', '-1', '1e2', '1.0000001', '9007199255', '1,5', ''])
      expect(parseCountMicros(v)).toBeNull();
  });
  it('requires exact item allocations to specific movement IDs', () => {
    expect(countAllocations(conflict, { x: '0.1', y: '0.05', z: '1' })).toEqual([
      { movementId: 'x', quantityMicros: 100000 },
      { movementId: 'y', quantityMicros: 50000 },
      { movementId: 'z', quantityMicros: 1000000 },
    ]);
    for (const v of [
      { x: '0.15', z: '1' },
      { x: '0.1', y: '0.04', z: '1' },
      { x: '0.1', y: '0.06', z: '1' },
      { x: '0.1', y: '0.05' },
      { x: '0.1', y: '0.05', z: '1', stale: '1' },
    ])
      expect(countAllocations(conflict, v)).toBeNull();
  });
});
