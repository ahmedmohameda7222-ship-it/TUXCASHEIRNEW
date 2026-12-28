import { useState } from 'react';
import type { DeliveryZonePoint, DeliveryZonePolygon } from '@tux/admin-contracts';
import { validDeliveryPolygon } from './deliveryZone';
const width = 640,
  height = 360;
function project(point: DeliveryZonePoint, zoom: number) {
  const scale = 256 * 2 ** zoom;
  const sin = Math.sin((point.latitude * Math.PI) / 180);
  return {
    x: ((point.longitude + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}
function unproject(x: number, y: number, zoom: number): DeliveryZonePoint {
  const scale = 256 * 2 ** zoom;
  return {
    longitude: Number(((x / scale) * 360 - 180).toFixed(6)),
    latitude: Number(
      ((Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / scale))) * 180) / Math.PI).toFixed(6),
    ),
  };
}
export function DeliveryBoundaryEditor({
  value,
  onChange,
  disabled,
}: {
  value: DeliveryZonePolygon | null;
  onChange(value: DeliveryZonePolygon | null): void;
  disabled: boolean;
}) {
  const [center, setCenter] = useState<DeliveryZonePoint>(
    value?.points[0] ?? { latitude: 30.0444, longitude: 31.2357 },
  );
  const [zoom, setZoom] = useState(13);
  const [lat, setLat] = useState(''),
    [lng, setLng] = useState('');
  const key = import.meta.env.VITE_GEOAPIFY_API_KEY as string | undefined;
  const origin = project(center, zoom);
  const points = value?.points ?? [];
  const coords = points.map((point) => {
    const p = project(point, zoom);
    return [p.x - origin.x + width / 2, p.y - origin.y + height / 2].join(',');
  });
  const add = (point: DeliveryZonePoint) => {
    if (!disabled && points.length < 100) onChange({ kind: 'POLYGON', points: [...points, point] });
  };
  const mapUrl = key
    ? `https://maps.geoapify.com/v1/staticmap?style=osm-bright&width=${width}&height=${height}&center=lonlat:${center.longitude},${center.latitude}&zoom=${zoom}&apiKey=${encodeURIComponent(key)}`
    : null;
  return (
    <fieldset className="delivery-boundary" disabled={disabled}>
      <legend>Zone coverage</legend>
      <label>
        <input type="radio" name="zone-coverage" checked={!value} onChange={() => onChange(null)} />{' '}
        Manual fee zone (POS only)
      </label>
      <label>
        <input
          type="radio"
          name="zone-coverage"
          checked={!!value}
          onChange={() => onChange({ kind: 'POLYGON', points: [] })}
        />{' '}
        Geographic delivery area
      </label>
      {value && (
        <>
          <p>Click map points around the area. At least three points form a boundary.</p>
          <div className="delivery-map-controls">
            <button type="button" onClick={() => setZoom((z) => Math.max(3, z - 1))}>
              −
            </button>
            <button type="button" onClick={() => setZoom((z) => Math.min(18, z + 1))}>
              +
            </button>
            {(
              [
                ['North', 0, -100],
                ['South', 0, 100],
                ['West', -100, 0],
                ['East', 100, 0],
              ] as const
            ).map(([label, x, y]) => (
              <button
                type="button"
                key={label}
                onClick={() => setCenter(unproject(origin.x + x, origin.y + y, zoom))}
              >
                {label}
              </button>
            ))}
          </div>
          {mapUrl ? (
            <div className="delivery-map" role="group" aria-label="Delivery area map">
              <img src={mapUrl} alt="Street map" draggable={false} />
              <svg
                viewBox={`0 0 ${width} ${height}`}
                aria-label="Click to add boundary point"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  const point = unproject(
                    origin.x + ((e.clientX - box.left) * width) / box.width - width / 2,
                    origin.y + ((e.clientY - box.top) * height) / box.height - height / 2,
                    zoom,
                  );
                  add(point);
                }}
              >
                <polygon
                  points={coords.join(' ')}
                  fill="rgba(13,110,253,.24)"
                  stroke="#0d6efd"
                  strokeWidth="2"
                />
                {coords.map((point, index) => {
                  const [cx, cy] = point.split(',');
                  return <circle key={index} cx={cx} cy={cy} r="5" fill="#0d6efd" />;
                })}
              </svg>
            </div>
          ) : (
            <p>
              The street map requires a configured map key. Coordinates may also be entered
              manually.
            </p>
          )}
          <div className="delivery-coordinate-fields">
            <label>
              Latitude
              <input value={lat} inputMode="decimal" onChange={(e) => setLat(e.target.value)} />
            </label>
            <label>
              Longitude
              <input value={lng} inputMode="decimal" onChange={(e) => setLng(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={
                !lat.trim() ||
                !lng.trim() ||
                !Number.isFinite(Number(lat)) ||
                !Number.isFinite(Number(lng)) ||
                Math.abs(Number(lat)) > 85 ||
                Math.abs(Number(lng)) > 180
              }
              onClick={() => {
                const point = { latitude: Number(lat), longitude: Number(lng) };
                add(point);
                setCenter(point);
                setLat('');
                setLng('');
              }}
            >
              Add point
            </button>
          </div>
          <ol>
            {points.map((point, index) => (
              <li key={index}>
                {point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}{' '}
                <button
                  type="button"
                  aria-label={`Remove point ${index + 1}`}
                  onClick={() =>
                    onChange({ kind: 'POLYGON', points: points.filter((_, i) => i !== index) })
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
          <p role="status">
            {validDeliveryPolygon(value)
              ? 'Valid boundary'
              : `${points.length} points — boundary must not cross itself`}
          </p>
        </>
      )}
    </fieldset>
  );
}
