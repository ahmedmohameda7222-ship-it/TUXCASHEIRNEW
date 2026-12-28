import { useEffect, useState, type MouseEvent } from 'react';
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
  disabled = false,
}: {
  latitude: number | null;
  longitude: number | null;
  onSelect: (latitude: number, longitude: number) => void;
  disabled?: boolean;
}) {
  const geoapifyKey = (import.meta.env.VITE_MENU_GEOAPIFY_API_KEY as string | undefined)?.trim();
  const template = geoapifyKey
    ? 'https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=' +
      encodeURIComponent(geoapifyKey)
    : import.meta.env.VITE_TUX_MAP_TILE_URL;
  const attribution = geoapifyKey ? 'Geoapify' : import.meta.env.VITE_TUX_MAP_ATTRIBUTION;
  const [open, setOpen] = useState(false),
    [center, setCenter] = useState(() => toWorld(latitude ?? 30.0444, longitude ?? 31.2357)),
    [attempt, setAttempt] = useState(0);
  const [tileStatus, setTileStatus] = useState<Record<string, 'loaded' | 'failed'>>({});
  const [timedOutViewport, setTimedOutViewport] = useState<string | null>(null);
  const available = Boolean(
    template &&
    attribution &&
    template.startsWith('https://') &&
    ['{z}', '{x}', '{y}'].every((part) => template.includes(part)),
  );

  const left = center.x - width / 2,
    top = center.y - height / 2;
  const tiles: { x: number; y: number; url: string; key: string }[] = [];
  for (let y = Math.floor(top / tileSize); y <= Math.floor((top + height) / tileSize); y++) {
    if (y < 0 || y >= n) continue;
    for (let x = Math.floor(left / tileSize); x <= Math.floor((left + width) / tileSize); x++) {
      tiles.push({
        x,
        y,
        key: `${attempt}:${x}:${y}`,
        url: (template ?? '')
          .replaceAll('{z}', '16')
          .replaceAll('{x}', String(((x % n) + n) % n))
          .replaceAll('{y}', String(y)),
      });
    }
  }
  const viewportKey = tiles.map((t) => t.key).join('|');
  const loaded = tiles.length > 0 && tiles.every((t) => tileStatus[t.key] === 'loaded');
  const failed =
    tiles.some((t) => tileStatus[t.key] === 'failed') || timedOutViewport === viewportKey;
  useEffect(() => {
    if (!available || !open || loaded || failed) return;
    const timer = window.setTimeout(() => setTimedOutViewport(viewportKey), 12000);
    return () => window.clearTimeout(timer);
  }, [available, open, loaded, failed, viewportKey]);
  if (!available) return null;
  const retry = () => {
    setAttempt((n) => n + 1);
    setTileStatus({});
    setTimedOutViewport(null);
  };
  const setStatus = (key: string, status: 'loaded' | 'failed') =>
    setTileStatus((old) => (old[key] === status ? old : { ...old, [key]: status }));
  const canChoose = loaded && !failed && !disabled;
  const point = latitude !== null && longitude !== null ? toWorld(latitude, longitude) : null;
  const choose = (e: MouseEvent<HTMLDivElement>) => {
    if (!canChoose) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const location = toLocation(
      left + ((e.clientX - bounds.left) / bounds.width) * width,
      top + ((e.clientY - bounds.top) / bounds.height) * height,
    );
    onSelect(location.latitude, location.longitude);
  };
  const pan = (x: number, y: number) => {
    // Revalidate all displayed tile elements after navigation, including cached tiles.
    retry();
    setCenter((old) => ({
      x: old.x + x,
      y: Math.max(height / 2, Math.min(n * tileSize - height / 2, old.y + y)),
    }));
  };
  return (
    <>
      <button
        type="button"
        className="tux-account-outline"
        disabled={disabled}
        onClick={() => {
          if (!open) {
            setCenter(toWorld(latitude ?? 30.0444, longitude ?? 31.2357));
            retry();
          }
          setOpen(!open);
        }}
      >
        {open ? 'Hide map' : 'Choose location on map'}
      </button>
      {open && (
        <>
          <p>Move the map and select your building.</p>
          <div
            className="tux-address-map"
            style={{ width: '100%', maxWidth: width, aspectRatio: `${width}/${height}` }}
            role="group"
            aria-label="Delivery location map"
            onClick={choose}
            aria-disabled={!canChoose}
            aria-busy={!loaded && !failed}
          >
            {tiles.map((t) => (
              <img
                key={t.key}
                src={t.url}
                alt=""
                draggable={false}
                onLoad={(event) =>
                  setStatus(
                    t.key,
                    event.currentTarget.naturalWidth > 0 && event.currentTarget.naturalHeight > 0
                      ? 'loaded'
                      : 'failed',
                  )
                }
                onError={() => setStatus(t.key, 'failed')}
                referrerPolicy={geoapifyKey ? 'origin' : 'no-referrer'}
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
            {!geoapifyKey && <span className="tux-address-map-credit">{attribution}</span>}
          </div>
          {geoapifyKey && (
            <p className="tux-account-caption">
              Powered by{' '}
              <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">
                Geoapify
              </a>
              {' · '}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noopener noreferrer"
              >
                © OpenStreetMap contributors
              </a>
              {' · '}
              <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">
                © OpenMapTiles
              </a>
            </p>
          )}
          {failed ? (
            <>
              <p role="alert" className="tux-account-alert">
                Map unavailable. Retry the map or use Detect my location before saving.
              </p>
              <button
                type="button"
                className="tux-account-outline"
                disabled={disabled}
                onClick={retry}
              >
                Retry map
              </button>
            </>
          ) : !loaded ? (
            <p role="status">Loading map…</p>
          ) : null}
          <div className="tux-account-actions tux-address-map-controls">
            <button
              type="button"
              aria-label="Move map north"
              disabled={disabled || (!loaded && !failed)}
              onClick={() => pan(0, -100)}
            >
              ↑
            </button>
            <button
              type="button"
              aria-label="Move map west"
              disabled={disabled || (!loaded && !failed)}
              onClick={() => pan(-100, 0)}
            >
              ←
            </button>
            <button
              type="button"
              aria-label="Move map east"
              disabled={disabled || (!loaded && !failed)}
              onClick={() => pan(100, 0)}
            >
              →
            </button>
            <button
              type="button"
              aria-label="Move map south"
              disabled={disabled || (!loaded && !failed)}
              onClick={() => pan(0, 100)}
            >
              ↓
            </button>
            <button
              type="button"
              disabled={!canChoose}
              onClick={() => {
                if (!canChoose) return;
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
