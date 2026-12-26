/** Canonical zone directory. Historical rider/routing tables are not part of this workspace. */
export type AdminDeliveryZone = {
  id: string;
  shopId: string;
  name: string;
  feeMinor: number;
  active: boolean;
  sortOrder: number;
  version: number;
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
