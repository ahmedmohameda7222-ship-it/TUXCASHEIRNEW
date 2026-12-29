export class AddressSaveUncertainError extends Error {
  constructor() {
    super('Could not confirm the save. Retry to check the same address.');
    this.name = 'AddressSaveUncertainError';
  }
}
export class AddressConflictError extends Error {
  constructor() {
    super('Address changed. Refresh your saved addresses and try again.');
    this.name = 'AddressConflictError';
  }
}
export type SavedAddressDraft = {
  address: string;
  buildingNumber: string;
  apartmentNumber?: string | null;
  landmark?: string | null;
  latitude: number | null;
  longitude: number | null;
};
export type SavedAddress = {
  id: string;
  revision: number;
  address: string;
  buildingNumber: string;
  apartmentNumber: string | null;
  landmark: string | null;
  latitude: number;
  longitude: number;
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function field(value: unknown, limit: number, label: string, required = false): string | null {
  if (value != null && typeof value !== 'string') throw new Error('Invalid ' + label);
  const clean = (value as string | null | undefined)?.trim() || null;
  if ((required && !clean) || (clean && clean.length > limit))
    throw new Error('Enter a valid ' + label + '.');
  return clean;
}
export function validateSavedAddress(
  draft: SavedAddressDraft,
  requireApartment = true,
): Omit<SavedAddress, 'id' | 'revision'> {
  const { latitude, longitude } = draft;
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    throw new Error('Detect your location or place the delivery pin first.');
  return {
    address: field(draft.address, 300, 'address', true)!,
    buildingNumber: field(draft.buildingNumber, 50, 'building number', true)!,
    apartmentNumber: field(draft.apartmentNumber, 50, 'apartment number', requireApartment),
    landmark: field(draft.landmark, 300, 'landmark'),
    latitude,
    longitude,
  };
}
export function parseSavedAddress(value: unknown, subject: string): SavedAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid saved address.');
  const row = value as Record<string, unknown>;
  if (
    row.auth_user_id !== subject ||
    typeof row.id !== 'string' ||
    !uuid.test(row.id) ||
    typeof row.revision !== 'number' ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1
  )
    throw new Error('Invalid saved address.');
  return {
    id: row.id,
    revision: row.revision,
    ...validateSavedAddress(
      {
        address: row.address as string,
        buildingNumber: row.building_number as string,
        apartmentNumber: row.apartment_number as string | null,
        landmark: row.landmark as string | null,
        latitude: row.latitude as number,
        longitude: row.longitude as number,
      },
      false,
    ),
  };
}
