import { useState, type MouseEvent } from 'react';
const n = 2 ** 16,
  tileSize = 256;
const toWorld = (lat: number, lon: number) => ({
  x: ((lon + 180) / 360) * n * tileSize,
  y:
    ((1 - Math.asinh(Math.tan((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180)) / Math.PI) / 2) *
    n *
    tileSize,
});
const toLocation = (x: number, y: number) => ({
  latitude: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (n * tileSize)))) * 180) / Math.PI,
  longitude: (((((x / (n * tileSize)) * 360) % 360) + 360) % 360) - 180,
});
const width = 300,
  height = 220;
export function SavedAddressMap({
  latitude,
  longitude,
  onSelect,
}: {
  latitude: number | null;
  longitude: number | null;
  onSelect: (latitude: number, longitude: number) => void;
}) {
  const template = import.meta.env.VITE_TUX_MAP_TILE_URL;
  const attribution = import.meta.env.VITE_TUX_MAP_ATTRIBUTION;
  const [open, setOpen] = useState(false),
    [center, setCenter] = useState(() => toWorld(latitude ?? 30.0444, longitude ?? 31.2357));
  if (
    !template ||
    !attribution ||
    !template.startsWith('https://') ||
    !['{z}', '{x}', '{y}'].every((part) => template.includes(part))
  )
    return null;
  const left = center.x - width / 2,
    top = center.y - height / 2;
  const tiles = [];
  for (let y = Math.floor(top / tileSize); y <= Math.floor((top + height) / tileSize); y++) {
    if (y < 0 || y >= n) continue;
    for (let x = Math.floor(left / tileSize); x <= Math.floor((left + width) / tileSize); x++) {
      tiles.push({
        x,
        y,
        url: template
          .replaceAll('{z}', '16')
          .replaceAll('{x}', String(((x % n) + n) % n))
          .replaceAll('{y}', String(y)),
      });
    }
  }
  const point = latitude !== null && longitude !== null ? toWorld(latitude, longitude) : null;
  const choose = (e: MouseEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    const location = toLocation(
      left + ((e.clientX - bounds.left) / bounds.width) * width,
      top + ((e.clientY - bounds.top) / bounds.height) * height,
    );
    onSelect(location.latitude, location.longitude);
  };
  const pan = (x: number, y: number) =>
    setCenter((old) => ({
      x: old.x + x,
      y: Math.max(height / 2, Math.min(n * tileSize - height / 2, old.y + y)),
    }));
  return (
    <>
      <button
        type="button"
        className="tux-account-outline"
        onClick={() => {
          if (!open) setCenter(toWorld(latitude ?? 30.0444, longitude ?? 31.2357));
          setOpen(!open);
        }}
      >
        {open ? 'Hide map' : 'Choose location on map'}
      </button>
      {open && (
        <>
          <p>
            Move the map and select your building. Map tiles are loaded from the configured map
            provider.
          </p>
          <div
            className="tux-address-map"
            style={{ width: '100%', maxWidth: width, aspectRatio: `${width}/${height}` }}
            role="group"
            aria-label="Delivery location map"
            onClick={choose}
          >
            {tiles.map((t) => (
              <img
                key={`${t.x}:${t.y}`}
                src={t.url}
                alt=""
                draggable={false}
                referrerPolicy="no-referrer"
                style={{
                  position: 'absolute',
                  width: `${(tileSize / width) * 100}%`,
                  height: `${(tileSize / height) * 100}%`,
                  left: `${((t.x * tileSize - left) / width) * 100}%`,
                  top: `${((t.y * tileSize - top) / height) * 100}%`,
                }}
              />
            ))}
            {point && (
              <span
                className="tux-address-map-pin"
                aria-hidden
                style={{
                  left: `${((point.x - left) / width) * 100}%`,
                  top: `${((point.y - top) / height) * 100}%`,
                }}
              >
                ●
              </span>
            )}
            <span className="tux-address-map-credit">{attribution}</span>
          </div>
          <div className="tux-account-actions">
            <button type="button" aria-label="Move map north" onClick={() => pan(0, -100)}>
              ↑
            </button>
            <button type="button" aria-label="Move map west" onClick={() => pan(-100, 0)}>
              ←
            </button>
            <button type="button" aria-label="Move map east" onClick={() => pan(100, 0)}>
              →
            </button>
            <button type="button" aria-label="Move map south" onClick={() => pan(0, 100)}>
              ↓
            </button>
            <button
              type="button"
              onClick={() => {
                const loc = toLocation(center.x, center.y);
                onSelect(loc.latitude, loc.longitude);
              }}
            >
              Use map centre
            </button>
          </div>
        </>
      )}
    </>
  );
}
