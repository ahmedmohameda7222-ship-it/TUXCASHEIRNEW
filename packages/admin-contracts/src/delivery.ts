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
/** Reject duplicate, degenerate, self-intersecting polygons, and wrapped geometry. */
export function validDeliveryPolygon(boundary: DeliveryZonePolygon): boolean {
  const p = boundary.points;
  if (
    p.length < 3 ||
    p.length > 100 ||
    p.some(
      (x) =>
        !Number.isFinite(x.latitude) ||
        !Number.isFinite(x.longitude) ||
        Math.abs(x.latitude) > 85 ||
        Math.abs(x.longitude) > 180,
    )
  )
    return false;
  if (
    new Set(p.map((v) => `${v.latitude}:${v.longitude}`)).size !== p.length ||
    Math.max(...p.map((v) => v.longitude)) - Math.min(...p.map((v) => v.longitude)) >= 180
  )
    return false;
  const orient = (a: (typeof p)[number], b: (typeof p)[number], c: (typeof p)[number]) =>
    (b.longitude - a.longitude) * (c.latitude - a.latitude) -
    (b.latitude - a.latitude) * (c.longitude - a.longitude);
  let area = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!,
      b = p[(i + 1) % p.length]!;
    area += a.longitude * b.latitude - a.latitude * b.longitude;
    for (let j = i + 2; j < p.length; j++) {
      if (i === 0 && j === p.length - 1) continue;
      const c = p[j]!,
        d = p[(j + 1) % p.length]!;
      if (
        Math.max(a.latitude, b.latitude) < Math.min(c.latitude, d.latitude) ||
        Math.max(c.latitude, d.latitude) < Math.min(a.latitude, b.latitude) ||
        Math.max(a.longitude, b.longitude) < Math.min(c.longitude, d.longitude) ||
        Math.max(c.longitude, d.longitude) < Math.min(a.longitude, b.longitude)
      )
        continue;
      if (orient(a, b, c) * orient(a, b, d) <= 0 && orient(c, d, a) * orient(c, d, b) <= 0)
        return false;
    }
  }
  return Math.abs(area) > 1e-12;
}
