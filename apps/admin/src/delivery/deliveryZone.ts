import type { DeliveryZonePoint, DeliveryZonePolygon } from '@tux/admin-contracts';
import { validDeliveryPolygon } from '../../shared/deliveryGeometry';
export { validDeliveryPolygon } from '../../shared/deliveryGeometry';
import { detailPath } from '../components/layout/detailRoute';

export type DeliveryZoneDraft = {
  zoneId: string | null;
  expectedVersion: number | null;
  name: string;
  feeMinor: number;
  active: boolean;
  boundary?: DeliveryZonePolygon | null;
  customFeeAllowed?: boolean;
};

export function formatZoneFee(minor: number): string {
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

export function parseZoneFee(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function zonePayload(
  zone: { id: string; version: number } | null,
  name: string,
  fee: string,
  active: boolean,
  boundary?: DeliveryZonePolygon | null,
  customFeeAllowed?: boolean,
): DeliveryZoneDraft | null {
  const feeMinor = parseZoneFee(fee);
  if (
    !name.trim() ||
    feeMinor === null ||
    (boundary && !validDeliveryPolygon(boundary)) ||
    (customFeeAllowed && (boundary || feeMinor <= 0))
  )
    return null;
  return {
    zoneId: zone?.id ?? null,
    expectedVersion: zone?.version ?? null,
    name: name.trim(),
    feeMinor,
    active,
    ...(boundary === undefined ? {} : { boundary }),
    ...(customFeeAllowed === undefined ? {} : { customFeeAllowed }),
  };
}

export function pinZoneDeletion(zone: { id: string; version: number; name: string }) {
  return { zoneId: zone.id, expectedVersion: zone.version, name: zone.name };
}
export type ZoneDeletion = ReturnType<typeof pinZoneDeletion>;

export function legacyDeliveryDestination(
  path: string,
  search: string,
  canViewOrders: boolean,
): string | null {
  const orderId = new URLSearchParams(search).get('orderId');
  if (orderId?.trim() && canViewOrders) return detailPath('/orders', orderId);
  return path !== '/delivery' || orderId !== null ? '/delivery' : null;
}

/** Shared edge/vertex also shares coverage, matching the inclusive database polygon check. */
export function polygonsShareCoverage(a: DeliveryZonePolygon, b: DeliveryZonePolygon): boolean {
  if (!validDeliveryPolygon(a) || !validDeliveryPolygon(b)) return false;
  const orient = (p: DeliveryZonePoint, q: DeliveryZonePoint, r: DeliveryZonePoint) =>
    (q.longitude - p.longitude) * (r.latitude - p.latitude) -
    (q.latitude - p.latitude) * (r.longitude - p.longitude);
  const onSegment = (p: DeliveryZonePoint, q: DeliveryZonePoint, r: DeliveryZonePoint) =>
    orient(p, q, r) === 0 &&
    r.longitude >= Math.min(p.longitude, q.longitude) &&
    r.longitude <= Math.max(p.longitude, q.longitude) &&
    r.latitude >= Math.min(p.latitude, q.latitude) &&
    r.latitude <= Math.max(p.latitude, q.latitude);
  const cross = (
    p: DeliveryZonePoint,
    q: DeliveryZonePoint,
    r: DeliveryZonePoint,
    s: DeliveryZonePoint,
  ) => {
    const o1 = orient(p, q, r),
      o2 = orient(p, q, s),
      o3 = orient(r, s, p),
      o4 = orient(r, s, q);
    return (
      onSegment(p, q, r) ||
      onSegment(p, q, s) ||
      onSegment(r, s, p) ||
      onSegment(r, s, q) ||
      (o1 * o2 < 0 && o3 * o4 < 0)
    );
  };
  const contains = (points: DeliveryZonePoint[], p: DeliveryZonePoint) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const left = points[i]!,
        right = points[j]!;
      if (onSegment(left, right, p)) return true;
      if (
        left.latitude > p.latitude !== right.latitude > p.latitude &&
        p.longitude <
          ((right.longitude - left.longitude) * (p.latitude - left.latitude)) /
            (right.latitude - left.latitude) +
            left.longitude
      )
        inside = !inside;
    }
    return inside;
  };
  return (
    a.points.some((p, i) =>
      b.points.some((r, j) =>
        cross(p, a.points[(i + 1) % a.points.length]!, r, b.points[(j + 1) % b.points.length]!),
      ),
    ) ||
    contains(a.points, b.points[0]!) ||
    contains(b.points, a.points[0]!)
  );
}
