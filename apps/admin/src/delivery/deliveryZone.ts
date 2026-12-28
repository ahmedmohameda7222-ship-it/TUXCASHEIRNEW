import type { DeliveryZonePolygon } from '@tux/admin-contracts';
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
): DeliveryZoneDraft | null {
  const feeMinor = parseZoneFee(fee);
  if (!name.trim() || feeMinor === null || (boundary && !validDeliveryPolygon(boundary)))
    return null;
  return {
    zoneId: zone?.id ?? null,
    expectedVersion: zone?.version ?? null,
    name: name.trim(),
    feeMinor,
    active,
    ...(boundary === undefined ? {} : { boundary }),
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
