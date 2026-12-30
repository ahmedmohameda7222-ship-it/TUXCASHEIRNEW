import { describe, it, expect } from 'vitest';
import type { OrderDraft, DeliveryZone } from '@tux/domain';
import {
  confirmPosLocation,
  clearPosLocation,
  editPosAddress,
  chooseManualZone,
  chooseCustomZone,
} from './posDeliverySelection';
const d = {
  delivery: {
    address: 'Customer street',
    zoneId: 'old',
    zoneLabel: 'Old',
    configuredFeeMinor: 500,
    finalFeeMinor: 500,
  },
} as unknown as OrderDraft;
const zone = {
  id: 'a',
  name: 'A',
  feeMinor: 2000,
  active: true,
  sortOrder: 1,
  boundary: {
    kind: 'POLYGON',
    points: [
      { latitude: 29, longitude: 31 },
      { latitude: 29, longitude: 32 },
      { latitude: 30, longitude: 32 },
      { latitude: 30, longitude: 31 },
    ],
  },
} as unknown as DeliveryZone;
const custom = {
  ...zone,
  id: 'custom',
  name: 'Custom',
  boundary: null,
  customFeeAllowed: true,
  feeMinor: 6000,
} as unknown as DeliveryZone;
const inPoint = { latitude: 29.5, longitude: 31.5 },
  outside = { latitude: 28, longitude: 31 };
describe('phone order delivery selection', () => {
  it('updates zone and fee when confirmed pin is inside', () =>
    expect(confirmPosLocation(d, [zone], inPoint, 'Confirmed address').delivery).toMatchObject({
      location: inPoint,
      zoneId: 'a',
      finalFeeMinor: 2000,
      address: 'Confirmed address',
    }));
  it('clears stale price on outside location and disallows normal manual zone', () => {
    const out = confirmPosLocation(d, [zone], outside, 'Outside address');
    expect(out.delivery).toMatchObject({ location: outside, zoneId: null, finalFeeMinor: 0 });
    expect(chooseManualZone(out, zone)).toBe(out);
    expect(chooseCustomZone(out, [zone, custom], custom).delivery).toMatchObject({
      zoneId: 'custom',
      configuredFeeMinor: 6000,
      finalFeeMinor: 0,
    });
  });
  it('clears location and fee when the address changes; permits manual fallback', () => {
    const cleared = clearPosLocation(confirmPosLocation(d, [zone], inPoint, 'Confirmed address'));
    expect(cleared.delivery).toMatchObject({ location: null, zoneId: null, finalFeeMinor: 0 });
    expect(chooseManualZone(cleared, zone).delivery.zoneId).toBe('a');
  });
  it('clears manual zone and fees when editing the full address without a location', () => {
    expect(editPosAddress(d, 'Different street').delivery).toMatchObject({
      address: 'Different street',
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: 0,
      finalFeeMinor: 0,
    });
    expect(editPosAddress(d, 'Customer street')).toBe(d);
  });
  it('does not confirm a blank address even with a valid pin', () => {
    expect(confirmPosLocation(d, [zone], inPoint, '  ')).toBe(d);
  });
  it('cannot select custom while inside a normal zone or without a point', () => {
    const inside = confirmPosLocation(d, [zone], inPoint, 'Confirmed address');
    expect(chooseCustomZone(inside, [zone, custom], custom)).toBe(inside);
    expect(chooseCustomZone(d, [zone, custom], custom)).toBe(d);
  });
});
