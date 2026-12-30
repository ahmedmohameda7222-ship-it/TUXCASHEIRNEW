import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { MapPin } from 'lucide-react';
import { useMenu } from '@/context/MenuContext';
const tileSize = 256;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
type Point = { x: number; y: number };
const toWorld = (lat: number, lon: number, z: number) => ({
  x: ((lon + 180) / 360) * 2 ** z * tileSize,
  y:
    ((1 - Math.asinh(Math.tan((clamp(lat, -85, 85) * Math.PI) / 180)) / Math.PI) / 2) *
    2 ** z *
    tileSize,
});
const toLocation = (x: number, y: number, z: number) => ({
  latitude: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (2 ** z * tileSize)))) * 180) / Math.PI,
  longitude: (((((x / (2 ** z * tileSize)) * 360) % 360) + 360) % 360) - 180,
});
export function SavedAddressMap({
  latitude,
  longitude,
  onSelect,
  onPreview,
  disabled = false,
}: {
  latitude: number | null;
  longitude: number | null;
  onSelect: (lat: number, lon: number) => void;
  onPreview?: (lat: number, lon: number) => void;
  disabled?: boolean;
}) {
  const { shop } = useMenu();
  const referenceLatitude = shop?.latitude ?? null;
  const referenceLongitude = shop?.longitude ?? null;
  const initialLocation = latitude !== null && longitude !== null;
  const referenceAvailable = referenceLatitude !== null && referenceLongitude !== null;
  const initialZoom = initialLocation || referenceAvailable ? 16 : 6;
  const initialLatitude = initialLocation
    ? latitude
    : referenceAvailable
      ? referenceLatitude
      : 26.8;
  const initialLongitude = initialLocation
    ? longitude
    : referenceAvailable
      ? referenceLongitude
      : 30.8;
  const geoapifyKey = (import.meta.env.VITE_MENU_GEOAPIFY_API_KEY as string | undefined)?.trim();
  const template = geoapifyKey
    ? 'https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=' +
      encodeURIComponent(geoapifyKey)
    : import.meta.env.VITE_TUX_MAP_TILE_URL;
  const attribution = geoapifyKey ? 'Geoapify' : import.meta.env.VITE_TUX_MAP_ATTRIBUTION;
  const available = Boolean(
    template &&
    attribution &&
    template.startsWith('https://') &&
    ['{z}', '{x}', '{y}'].every((p) => template.includes(p)),
  );
  const mapRef = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 320, height: 320 });
  useEffect(() => {
    const node = mapRef.current;
    if (!node) return;
    const measure = () =>
      setSize({ width: Math.max(1, node.clientWidth), height: Math.max(1, node.clientHeight) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [zoom, setZoom] = useState(initialZoom);
  const [center, setCenter] = useState(() =>
    toWorld(initialLatitude, initialLongitude, initialZoom),
  );
  const manuallyMoved = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [timeout, setTimeoutId] = useState('');
  const [drag, setDrag] = useState<Point>({ x: 0, y: 0 });
  const [scale, setScale] = useState(1);
  const pointer = useRef(new Map<number, Point>());
  const initial = useRef<Point>({ x: 0, y: 0 });
  const offset = useRef<Point>({ x: 0, y: 0 });
  const pinching = useRef(false);
  const pinchDistance = useRef(0);
  const pinchScale = useRef(1);
  const centerRef = useRef(center);
  centerRef.current = center;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    if (latitude !== null && longitude !== null) {
      const currentZoom = !manuallyMoved.current && zoomRef.current < 13 ? 16 : zoomRef.current;
      setZoom(currentZoom);
      setCenter(toWorld(latitude, longitude, currentZoom));
    }
  }, [latitude, longitude]);
  useEffect(() => {
    if (!manuallyMoved.current && referenceAvailable && latitude === null && longitude === null) {
      setZoom(16);
      setCenter(toWorld(referenceLatitude, referenceLongitude, 16));
    }
  }, [referenceLatitude, referenceLongitude, referenceAvailable, latitude, longitude]);
  const left = center.x - width / 2,
    top = center.y - height / 2,
    n = 2 ** zoom;
  const tiles: { x: number; y: number; url: string; key: string }[] = [];
  for (
    let y = Math.floor((top - 128) / tileSize);
    y <= Math.floor((top + height + 128) / tileSize);
    y++
  ) {
    if (y < 0 || y >= n) continue;
    for (
      let x = Math.floor((left - 128) / tileSize);
      x <= Math.floor((left + width + 128) / tileSize);
      x++
    ) {
      const tx = ((x % n) + n) % n;
      const key = zoom + ':' + x + ':' + y + ':' + attempt;
      tiles.push({
        x,
        y,
        key,
        url: (template ?? '')
          .replaceAll('{z}', String(zoom))
          .replaceAll('{x}', String(tx))
          .replaceAll('{y}', String(y)),
      });
    }
  }
  const visible = tiles.filter(
    (t) =>
      t.x * tileSize < left + width &&
      (t.x + 1) * tileSize > left &&
      t.y * tileSize < top + height &&
      (t.y + 1) * tileSize > top,
  );
  const viewport = visible.map((t) => t.key).join('|');
  const loaded = visible.length > 0 && visible.every((t) => status[t.key] === true);
  const failed = visible.some((t) => status[t.key] === false) || timeout === viewport;
  useEffect(() => {
    if (!available || loaded || failed) return;
    const timer = window.setTimeout(() => setTimeoutId(viewport), 12000);
    return () => window.clearTimeout(timer);
  }, [available, loaded, failed, viewport]);
  // Keep status only for current/overscan tiles, never all historical pans.
  const tileKeys = tiles.map((tile) => tile.key).join('|');
  useEffect(() => {
    const current = new Set(tileKeys.split('|'));
    setStatus((old) =>
      Object.keys(old).some((key) => !current.has(key))
        ? Object.fromEntries(Object.entries(old).filter(([key]) => current.has(key)))
        : old,
    );
  }, [tileKeys]);
  const wheelZoom = useRef<(delta: number) => void>(() => undefined);
  useEffect(() => {
    const node = mapRef.current;
    if (!node || !available) return;
    const onWheel = (event: WheelEvent) => {
      // Pointer hover alone should scroll the page; focus the map to zoom.
      if (document.activeElement !== node || disabled || event.deltaY === 0) return;
      event.preventDefault();
      wheelZoom.current(event.deltaY);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [available, disabled]);
  if (!available) return null;
  const retry = () => {
    setAttempt((n) => n + 1);
    setStatus({});
    setTimeoutId('');
  };
  const move = (point: Point, z = zoom) => {
    manuallyMoved.current = true;
    const max = 2 ** z * tileSize;
    const next = { x: point.x, y: clamp(point.y, height / 2, max - height / 2) };
    setCenter(next);
    const loc = toLocation(next.x, next.y, z);
    onPreview?.(loc.latitude, loc.longitude);
  };
  const changeZoom = (d: number, base = center) => {
    const z = clamp(zoom + d, 6, 19);
    if (z === zoom) return;
    const ratio = 2 ** (z - zoom);
    setZoom(z);
    move({ x: base.x * ratio, y: base.y * ratio }, z);
  };
  wheelZoom.current = (delta) => changeZoom(delta < 0 ? 1 : -1);
  const local = (event: PointerEvent<HTMLDivElement>): Point => {
    const b = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - b.left) * width) / b.width,
      y: ((event.clientY - b.top) * height) / b.height,
    };
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const p = local(event);
    pointer.current.set(event.pointerId, p);
    if (pointer.current.size === 1) {
      initial.current = p;
      offset.current = { x: 0, y: 0 };
      pinching.current = false;
    } else if (pointer.current.size === 2) {
      const [a, b] = [...pointer.current.values()] as [Point, Point];
      pinching.current = true;
      pinchDistance.current = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      pinchScale.current = 1;
    }
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointer.current.has(event.pointerId)) return;
    const p = local(event);
    pointer.current.set(event.pointerId, p);
    if (pinching.current) {
      if (pointer.current.size === 2) {
        const [a, b] = [...pointer.current.values()] as [Point, Point];
        pinchScale.current = clamp(
          Math.hypot(a.x - b.x, a.y - b.y) / pinchDistance.current,
          0.5,
          2,
        );
        setScale(pinchScale.current);
      }
      return;
    }
    offset.current = { x: p.x - initial.current.x, y: p.y - initial.current.y };
    setDrag(offset.current);
  };
  const end = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
    if (!pointer.current.has(event.pointerId)) return;
    if (!cancel) onMove(event);
    pointer.current.delete(event.pointerId);
    if (pointer.current.size) return;
    const old = centerRef.current;
    const delta = offset.current;
    setDrag({ x: 0, y: 0 });
    setScale(1);
    if (cancel) return;
    if (pinching.current) {
      changeZoom(Math.round(Math.log2(pinchScale.current)));
      return;
    }
    if (Math.hypot(delta.x, delta.y) > 2) move({ x: old.x - delta.x, y: old.y - delta.y });
  };
  return (
    <>
      <p>Move the map until the pin marks your delivery location.</p>
      <div
        ref={mapRef}
        className="tux-address-map"
        role="group"
        aria-label="Delivery location map"
        tabIndex={0}
        aria-busy={!loaded && !failed}
        onPointerDown={down}
        onPointerMove={onMove}
        onPointerUp={(e) => end(e)}
        onPointerCancel={(e) => end(e, true)}
        onKeyDown={(e) => {
          if (disabled) return;
          const k = e.key;
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-'].includes(k)) {
            e.preventDefault();
            if (k === '+' || k === '-') changeZoom(k === '+' ? 1 : -1);
            else
              move({
                x: center.x + (k === 'ArrowLeft' ? -100 : k === 'ArrowRight' ? 100 : 0),
                y: center.y + (k === 'ArrowUp' ? -100 : k === 'ArrowDown' ? 100 : 0),
              });
          }
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            transform:
              'translate(' +
              (drag.x / width) * 100 +
              '%,' +
              (drag.y / height) * 100 +
              '%) scale(' +
              scale +
              ')',
          }}
        >
          {tiles.map((t) => (
            <img
              key={t.key}
              src={t.url}
              alt=""
              draggable={false}
              referrerPolicy={geoapifyKey ? 'origin' : 'no-referrer'}
              onLoad={(e) => {
                const ok = e.currentTarget.naturalWidth > 0 && e.currentTarget.naturalHeight > 0;
                setStatus((old) => (old[t.key] === ok ? old : { ...old, [t.key]: ok }));
              }}
              onError={() => setStatus((old) => ({ ...old, [t.key]: false }))}
              style={{
                position: 'absolute',
                width: (tileSize / width) * 100 + '%',
                height: (tileSize / height) * 100 + '%',
                left: ((t.x * tileSize - left) / width) * 100 + '%',
                top: ((t.y * tileSize - top) / height) * 100 + '%',
              }}
            />
          ))}
        </div>
        <span className="tux-address-map-pin" aria-hidden="true">
          <MapPin size={42} strokeWidth={2.5} fill="#b92228" color="white" />
        </span>
        <div className="tux-address-map-zoom" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={disabled || zoom === 19}
            onClick={() => changeZoom(1)}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={disabled || zoom === 6}
            onClick={() => changeZoom(-1)}
          >
            −
          </button>
        </div>
        {!geoapifyKey && <span className="tux-address-map-credit">{attribution}</span>}
      </div>
      {geoapifyKey && (
        <p className="tux-account-caption">
          <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">
            Powered by Geoapify
          </a>{' '}
          ·{' '}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noopener noreferrer"
          >
            © OpenStreetMap contributors
          </a>{' '}
          ·{' '}
          <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">
            © OpenMapTiles
          </a>
        </p>
      )}
      {failed ? (
        <>
          <p role="alert" className="tux-account-alert">
            Map unavailable. Retry or use Detect my location before saving.
          </p>
          <button type="button" className="tux-account-outline" disabled={disabled} onClick={retry}>
            Retry map
          </button>
        </>
      ) : !loaded ? (
        <p role="status">Loading map…</p>
      ) : null}
      <button
        type="button"
        className="tux-account-primary"
        disabled={!loaded || failed || disabled}
        onClick={() => {
          const loc = toLocation(center.x, center.y, zoom);
          // Avoid changing an already selected GPS point by floating-point roundoff.
          onSelect(
            latitude !== null && Math.abs(latitude - loc.latitude) < 1e-10
              ? latitude
              : loc.latitude,
            longitude !== null && Math.abs(longitude - loc.longitude) < 1e-10
              ? longitude
              : loc.longitude,
          );
        }}
      >
        Confirm location
      </button>
    </>
  );
}
