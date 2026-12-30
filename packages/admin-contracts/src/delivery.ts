export type DeliveryZonePoint = { latitude: number; longitude: number };
export type DeliveryZonePolygon = { kind: 'POLYGON'; points: DeliveryZonePoint[] };
/** Canonical zone directory. Manual zones have no geographic boundary. */
export type AdminDeliveryZone = {
  id: string;
  shopId: string;
  name: string;
  feeMinor: number;
  active: boolean;
  sortOrder: number;
  version: number;
  boundary?: DeliveryZonePolygon | null;
  customFeeAllowed?: boolean;
};

export type AdminDeliveryWorkspace = {
  shopId: string;
  zones: readonly AdminDeliveryZone[];
};

export type AdminDeliveryConfigMutationResult =
  | {
      ok: true;
      version: number;
      zoneId: string;
      configurationVersion: number;
    }
  | { ok: false; code: string; currentVersion?: number };
