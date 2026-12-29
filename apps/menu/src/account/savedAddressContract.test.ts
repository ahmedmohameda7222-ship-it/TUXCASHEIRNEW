import { describe, expect, it } from 'vitest';
import { validateSavedAddress, parseSavedAddress } from './savedAddressContract';
const draft = {
  address: ' Street ',
  buildingNumber: ' 12 ',
  apartmentNumber: ' 3 ',
  landmark: '',
  latitude: 29.95,
  longitude: 31.25,
};
describe('saved delivery address contract', () => {
  it('requires a valid location, street, building and apartment', () => {
    expect(() => validateSavedAddress({ ...draft, latitude: null })).toThrow();
    expect(() => validateSavedAddress({ ...draft, longitude: 181 })).toThrow();
    expect(() => validateSavedAddress({ ...draft, buildingNumber: ' ' })).toThrow();
    expect(() => validateSavedAddress({ ...draft, apartmentNumber: ' ' })).toThrow();
    expect(validateSavedAddress(draft)).toEqual({
      address: 'Street',
      buildingNumber: '12',
      apartmentNumber: '3',
      landmark: null,
      latitude: 29.95,
      longitude: 31.25,
    });
  });
  it('rejects another account row and invalid revisions', () => {
    const row = {
      id: '12345678-0000-0000-0000-000000000001',
      auth_user_id: 'owner',
      address: 'Street',
      building_number: '12',
      apartment_number: null,
      landmark: null,
      latitude: 29.95,
      longitude: 31.25,
      revision: 1,
    };
    expect(parseSavedAddress(row, 'owner').revision).toBe(1);
    expect(() => parseSavedAddress(row, 'other')).toThrow();
    expect(() => parseSavedAddress({ ...row, revision: 0 }, 'owner')).toThrow();
  });
});
