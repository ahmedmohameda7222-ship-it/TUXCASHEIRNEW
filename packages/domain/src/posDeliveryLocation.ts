import type { DeliveryZone } from './catalog.ts';

export type DeliveryLocation = { readonly latitude: number; readonly longitude: number };
export type DeliveryPolygon = {
  readonly kind: 'POLYGON';
  readonly points: readonly DeliveryLocation[];
};

export function parseDeliveryLocation(raw: unknown): DeliveryLocation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Invalid delivery location');
  const { latitude, longitude } = raw as Record<string, unknown>;
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 85 ||
    Math.abs(longitude) > 180
  )
    throw new TypeError('Invalid delivery location');
  return { latitude, longitude };
}

export function parseDeliveryPolygon(raw: unknown): DeliveryPolygon {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Invalid delivery boundary');
  const { kind, points } = raw as Record<string, unknown>;
  if (kind !== 'POLYGON' || !Array.isArray(points) || points.length < 3 || points.length > 100)
    throw new TypeError('Invalid delivery boundary');
  return { kind, points: points.map(parseDeliveryLocation) };
}

export function polygonContainsPoint(
  points: readonly DeliveryLocation[],
  p: DeliveryLocation,
): boolean {
  if (points.length < 3 || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude))
    return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!,
      b = points[j]!;
    const cross =
      (b.longitude - a.longitude) * (p.latitude - a.latitude) -
      (b.latitude - a.latitude) * (p.longitude - a.longitude);
    // Include published polygon edges; use a small floating-point tolerance.
    if (
      Math.abs(cross) <= 1e-12 &&
      p.latitude >= Math.min(a.latitude, b.latitude) &&
      p.latitude <= Math.max(a.latitude, b.latitude) &&
      p.longitude >= Math.min(a.longitude, b.longitude) &&
      p.longitude <= Math.max(a.longitude, b.longitude)
    )
      return true;
    if (
      a.latitude > p.latitude !== b.latitude > p.latitude &&
      p.longitude <
        ((b.longitude - a.longitude) * (p.latitude - a.latitude)) / (b.latitude - a.latitude) +
          a.longitude
    )
      inside = !inside;
  }
  return inside;
}

/** The same overlap precedence as public delivery: priority, sort order, stable ID. */
export function selectPosDeliveryZone(
  zones: readonly DeliveryZone[],
  point: DeliveryLocation,
): DeliveryZone | null {
  return (
    [...zones]
      .filter(
        (z) =>
          z.active &&
          !z.customFeeAllowed &&
          z.boundary &&
          polygonContainsPoint(z.boundary.points, point),
      )
      .sort(
        (a, b) =>
          (b.priority ?? 0) - (a.priority ?? 0) ||
          a.sortOrder - b.sortOrder ||
          a.id.localeCompare(b.id),
      )[0] ?? null
  );
}
