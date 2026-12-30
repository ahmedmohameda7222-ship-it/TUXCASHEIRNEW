import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type {
  AdminDeliveryZone,
  DeliveryZonePoint,
  DeliveryZonePolygon,
} from '@tux/admin-contracts';
import {
  formatZoneFee,
  parseZoneFee,
  polygonsShareCoverage,
  validDeliveryPolygon,
} from './deliveryZone';
import { tileRectangle, tilesForViewport, type MapTile } from './mapTiles';
const width = 640,
  height = 640;
type Pixel = { x: number; y: number };
type View = { center: DeliveryZonePoint; zoom: number };
const defaultCenter = { latitude: 30.0444, longitude: 31.2357 };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
function project(point: DeliveryZonePoint, zoom: number): Pixel {
  const scale = 256 * 2 ** zoom;
  const sin = Math.sin((clamp(point.latitude, -85, 85) * Math.PI) / 180);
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
function boundedCenter(x: number, y: number, zoom: number) {
  const point = unproject(x, y, zoom);
  return { latitude: clamp(point.latitude, -85, 85), longitude: clamp(point.longitude, -180, 180) };
}
function fit(points: DeliveryZonePoint[]): View {
  if (!points.length) return { center: defaultCenter, zoom: 13 };
  const projected = points.map((point) => project(point, 0));
  const minX = Math.min(...projected.map((p) => p.x)),
    maxX = Math.max(...projected.map((p) => p.x));
  const minY = Math.min(...projected.map((p) => p.y)),
    maxY = Math.max(...projected.map((p) => p.y));
  const zoom = clamp(
    Math.floor(
      Math.log2(Math.min(520 / Math.max(maxX - minX, 1e-10), 520 / Math.max(maxY - minY, 1e-10))),
    ),
    3,
    15,
  );
  return { center: boundedCenter((minX + maxX) / 2, (minY + maxY) / 2, 0), zoom };
}
function moveView(view: View, from: Pixel, to: Pixel, nextZoom: number): View {
  const zoom = clamp(nextZoom, 3, 18);
  const old = project(view.center, view.zoom);
  const scale = 2 ** (zoom - view.zoom);
  return {
    zoom,
    center: boundedCenter(
      (old.x + from.x - width / 2) * scale - (to.x - width / 2),
      (old.y + from.y - height / 2) * scale - (to.y - height / 2),
      zoom,
    ),
  };
}
function zoneColor(id: string) {
  // Stable by persistent ID, independent of list order or name edits.
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return `hsl(${(hash * 137.508) % 360} 75% 33%)`;
}
type Gesture = {
  start: Pixel;
  current: Pixel;
  view: View;
  moved: boolean;
  pinch: boolean;
  distance: number;
  scale: number;
  zoneId: string | null;
  vertexIndex: number | null;
};
const middle = (a: Pixel, b: Pixel) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Pixel, b: Pixel) => Math.hypot(a.x - b.x, a.y - b.y);
export function DeliveryBoundaryEditor({
  value,
  onChange,
  disabled,
  zones = [],
  selectedZoneId,
  active = true,
  restaurant,
  overview = false,
  onUseCenter,
  editing = false,
  onEditingChange,
  draftName,
  draftFee,
}: {
  value: DeliveryZonePolygon | null;
  onChange(value: DeliveryZonePolygon | null): void;
  disabled: boolean;
  zones?: readonly AdminDeliveryZone[] | undefined;
  selectedZoneId?: string | undefined;
  active?: boolean;
  restaurant?: DeliveryZonePoint | undefined;
  overview?: boolean;
  onUseCenter?: (point: DeliveryZonePoint) => void;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  draftName?: string;
  draftFee?: string;
}) {
  const others = zones.filter(
    (zone) => zone.id !== selectedZoneId && zone.boundary && validDeliveryPolygon(zone.boundary),
  );
  const allPoints = [...(value?.points ?? []), ...others.flatMap((zone) => zone.boundary!.points)];
  const [view, setView] = useState<View>(() =>
    allPoints.length
      ? fit(restaurant ? [...allPoints, restaurant] : allPoints)
      : restaurant
        ? { center: restaurant, zoom: 15 }
        : fit(allPoints),
  );
  const mapped = overview || Boolean(value);
  const [mode, setMode] = useState<'navigate' | 'draw'>('navigate');
  const [history, setHistory] = useState<DeliveryZonePolygon[]>([]);
  const finishTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const [vertexPreview, setVertexPreview] = useState<{
    index: number;
    point: DeliveryZonePoint;
  } | null>(null);
  const [focusedZone, setFocusedZone] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (expanded && dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
  }, [expanded]);
  const [preview, setPreview] = useState<string | undefined>();
  const mapRef = useRef<HTMLDivElement>(null);
  const [markerScale, setMarkerScale] = useState(1.7);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const size = () =>
      setMarkerScale(Math.max(0.7, Math.min(3, 640 / Math.max(1, map.clientWidth))));
    size();
    const observer = new ResizeObserver(size);
    observer.observe(map);
    return () => observer.disconnect();
  }, [mapped, expanded]);
  const pointers = useRef(new Map<number, Pixel>());
  const gesture = useRef<Gesture | null>(null);
  const [tileStatus, setTileStatus] = useState<Record<string, { tile: MapTile; ready: boolean }>>(
    {},
  );
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchStatus, setSearchStatus] = useState('');
  const [results, setResults] = useState<{ label: string; point: DeliveryZonePoint }[]>([]);
  const searchAbort = useRef<AbortController | null>(null);
  const searchCache = useRef(new Map<string, { label: string; point: DeliveryZonePoint }[]>());
  useEffect(() => () => searchAbort.current?.abort(), []);
  const [lat, setLat] = useState(''),
    [lng, setLng] = useState('');
  const key = import.meta.env.VITE_GEOAPIFY_API_KEY as string | undefined;
  useEffect(() => {
    const map = mapRef.current;
    if (!mapped || !map || !key || disabled) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture.current || !event.deltaY) return;
      const box = map.getBoundingClientRect();
      const p = {
        x: ((event.clientX - box.left) * width) / box.width,
        y: ((event.clientY - box.top) * height) / box.height,
      };
      setView((v) => moveView(v, p, p, v.zoom + (event.deltaY < 0 ? 1 : -1)));
    };
    map.addEventListener('wheel', wheel, { passive: false });
    return () => map.removeEventListener('wheel', wheel);
  }, [mapped, key, disabled, expanded]);
  const origin = project(view.center, view.zoom);
  const points = value?.points ?? [];
  const toScreen = (point: DeliveryZonePoint) => {
    const p = project(point, view.zoom);
    return [p.x - origin.x + width / 2, p.y - origin.y + height / 2].join(',');
  };
  const displayPoints = vertexPreview
    ? points.map((point, index) => (index === vertexPreview.index ? vertexPreview.point : point))
    : points;
  const coords = displayPoints.map(toScreen);
  const valid = value !== null && validDeliveryPolygon(value);
  const overlapping = valid
    ? others.filter((zone) => polygonsShareCoverage(value!, zone.boundary!))
    : [];
  const applyPoints = (next: DeliveryZonePoint[]) => {
    if (!editing || disabled || !value) return;
    setHistory((previous) => [...previous.slice(-99), value]);
    onChange({ kind: 'POLYGON', points: next });
  };
  const undo = () => {
    const previous = history.at(-1);
    if (!previous) return;
    onChange(previous);
    setHistory((stack) => stack.slice(0, -1));
  };
  const finish = () => {
    if (!valid) return;
    setMode('navigate');
    onEditingChange?.(false);
    setHistory([]);
  };
  const begin = () => {
    setMode('draw');
    onEditingChange?.(true);
    setHistory([]);
  };
  const pointAt = (p: Pixel, viewport: View) => {
    const center = project(viewport.center, viewport.zoom);
    return boundedCenter(center.x + p.x - width / 2, center.y + p.y - height / 2, viewport.zoom);
  };
  const insertAfter = (index: number) => {
    const a = points[index],
      b = points[(index + 1) % points.length];
    if (!a || !b || points.length < 2 || points.length >= 100) return;
    const midpoint = {
      latitude: (a.latitude + b.latitude) / 2,
      longitude: (a.longitude + b.longitude) / 2,
    };
    applyPoints([...points.slice(0, index + 1), midpoint, ...points.slice(index + 1)]);
  };
  const add = (point: DeliveryZonePoint) => {
    if (
      !disabled &&
      points.length < 100 &&
      Math.abs(point.latitude) <= 85 &&
      Math.abs(point.longitude) <= 180
    )
      applyPoints([...points, point]);
  };
  const visibleTiles = tilesForViewport(origin.x, origin.y, view.zoom, width, height);
  const requestedTiles = tilesForViewport(origin.x, origin.y, view.zoom, width, height, 128);
  const requestedIds = new Set(requestedTiles.map((tile) => tile.id));
  const mapReady =
    Boolean(key) &&
    visibleTiles.length > 0 &&
    visibleTiles.every((tile) => tileStatus[tile.id]?.ready);
  const mapFailed =
    Boolean(key) && visibleTiles.some((tile) => tileStatus[tile.id]?.ready === false);
  // Retain already loaded tiles beneath the new zoom; their geographic placement
  // is transformed to the current viewport, never an incorrectly aligned screenshot.
  const fallback = Object.values(tileStatus)
    .filter(({ tile, ready }) => {
      if (!ready || requestedIds.has(tile.id) || Math.abs(tile.zoom - view.zoom) > 2 || mapReady)
        return false;
      const r = tileRectangle(tile, view.zoom, origin.x, origin.y, width, height);
      return r.left < 100 && r.top < 100 && r.left + r.width > 0 && r.top + r.height > 0;
    })
    .sort((a, b) => a.tile.zoom - b.tile.zoom)
    .map(({ tile }) => tile);
  const renderedTiles = [...fallback, ...requestedTiles];
  const hasImagery = Boolean(key) && renderedTiles.some((tile) => tileStatus[tile.id]?.ready);
  const recordTile = (tile: MapTile, ready: boolean) =>
    setTileStatus((previous) => {
      if (previous[tile.id]?.ready === ready) return previous;
      const next = { ...previous, [tile.id]: { tile, ready } };
      const stale = Object.keys(next).filter((id) => !requestedIds.has(id));
      while (Object.keys(next).length > 96 && stale.length) delete next[stale.shift()!];
      return next;
    });
  const draftColor = selectedZoneId ? zoneColor(selectedZoneId) : '#0d6efd';
  const mapInfo = others.find((zone) => zone.id === focusedZone);
  const local = (event: PointerEvent<HTMLDivElement>): Pixel => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * width) / box.width,
      y: ((event.clientY - box.top) * height) / box.height,
    };
  };
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || !key || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const p = local(event);
    pointers.current.set(event.pointerId, p);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size === 1) {
      const shape = event.target instanceof Element ? event.target.closest('[data-zone-id]') : null;
      const vertex =
        event.target instanceof Element ? event.target.closest('[data-vertex-index]') : null;
      gesture.current = {
        start: p,
        current: p,
        view,
        moved: false,
        pinch: false,
        distance: 0,
        scale: 1,
        zoneId: shape?.getAttribute('data-zone-id') ?? null,
        vertexIndex:
          editing && mode === 'draw' && mapReady && vertex
            ? Number(vertex.getAttribute('data-vertex-index'))
            : null,
      };
    } else if (pointers.current.size === 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()] as [Pixel, Pixel];
      const center = middle(a, b);
      setVertexPreview(null);
      gesture.current = {
        ...gesture.current,
        start: center,
        current: center,
        pinch: true,
        moved: true,
        distance: Math.max(distance(a, b), 1),
        scale: 1,
        vertexIndex: null,
      };
    }
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || !pointers.current.has(event.pointerId)) return;
    const p = local(event);
    pointers.current.set(event.pointerId, p);
    if (g.pinch) {
      if (pointers.current.size !== 2) return;
      const [a, b] = [...pointers.current.values()] as [Pixel, Pixel];
      g.current = middle(a, b);
      g.scale = clamp(distance(a, b) / g.distance, 0.5, 2);
    } else {
      g.current = p;
      g.moved ||= distance(g.start, p) > 10;
    }
    if (g.moved && g.vertexIndex !== null) {
      setVertexPreview({ index: g.vertexIndex, point: pointAt(g.current, g.view) });
    } else if (g.moved) {
      const box = event.currentTarget.getBoundingClientRect();
      const tx =
        ((g.current.x - g.start.x + (1 - g.scale) * (g.start.x - width / 2)) * box.width) / width;
      const ty =
        ((g.current.y - g.start.y + (1 - g.scale) * (g.start.y - height / 2)) * box.height) /
        height;
      setPreview(`translate(${tx}px,${ty}px) scale(${g.scale})`);
    }
  }
  function pointerEnd(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const g = gesture.current;
    if (!g || !pointers.current.has(event.pointerId)) return;
    if (!cancelled && !g.pinch) pointerMove(event);
    pointers.current.delete(event.pointerId);
    if (cancelled) {
      pointers.current.clear();
      gesture.current = null;
      setPreview(undefined);
      setVertexPreview(null);
      return;
    }
    if (pointers.current.size) return;
    gesture.current = null;
    setPreview(undefined);
    setVertexPreview(null);
    if (g.vertexIndex !== null) {
      if (g.moved)
        applyPoints(
          points.map((point, index) =>
            index === g.vertexIndex ? pointAt(g.current, g.view) : point,
          ),
        );
    } else if (g.moved || g.pinch) {
      const step = g.pinch ? Math.round(Math.log2(g.scale)) : 0;
      setView(moveView(g.view, g.start, g.current, g.view.zoom + step));
    } else if (editing && mode === 'draw' && mapReady) {
      const projected = project(g.view.center, g.view.zoom);
      add(
        unproject(
          projected.x + g.current.x - width / 2,
          projected.y + g.current.y - height / 2,
          g.view.zoom,
        ),
      );
    } else setFocusedZone(g.zoneId);
  }
  const zoomBy = (step: number) =>
    setView((v) =>
      moveView(v, { x: width / 2, y: height / 2 }, { x: width / 2, y: height / 2 }, v.zoom + step),
    );
  const panBy = (x: number, y: number) =>
    setView((v) => moveView(v, { x: 0, y: 0 }, { x: -x, y: -y }, v.zoom));
  async function searchAddress() {
    if (!key || search.trim().length < 3) return;
    searchAbort.current?.abort();
    const cacheKey = search.trim().toLowerCase();
    const cached = searchCache.current.get(cacheKey);
    if (cached) {
      setResults(cached);
      setSearching(false);
      setSearchStatus(cached.length ? '' : 'No matching address.');
      return;
    }
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearching(true);
    setSearchStatus('');
    setResults([]);
    try {
      const url = new URL('https://api.geoapify.com/v1/geocode/search');
      url.searchParams.set('text', search.trim());
      url.searchParams.set('filter', 'countrycode:eg');
      url.searchParams.set('limit', '5');
      url.searchParams.set('apiKey', key);
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'origin',
      });
      if (!response.ok) throw new Error('Lookup unavailable');
      const data = (await response.json()) as {
        features?: { properties?: { formatted?: string; lat?: number; lon?: number } }[];
      };
      const next = (data.features ?? []).flatMap(({ properties: p }) =>
        typeof p?.formatted === 'string' && typeof p.lat === 'number' && typeof p.lon === 'number'
          ? [{ label: p.formatted, point: { latitude: p.lat, longitude: p.lon } }]
          : [],
      );
      if (!controller.signal.aborted) {
        if (searchCache.current.size >= 16)
          searchCache.current.delete(searchCache.current.keys().next().value!);
        searchCache.current.set(cacheKey, next);
        setResults(next);
        if (!next.length) setSearchStatus('No matching address.');
      }
    } catch {
      if (!controller.signal.aborted) setSearchStatus('Address search unavailable.');
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  }
  const mapWorkspace = (
    <div className="delivery-map-workspace">
      {' '}
      {key && (
        <>
          <div className="delivery-map-controls">
            <label>
              Search address{' '}
              <input
                aria-label="Search map address"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void searchAddress();
                  }
                }}
              />
            </label>
            <button
              type="button"
              disabled={searching || search.trim().length < 3}
              onClick={() => void searchAddress()}
            >
              {searching ? 'Searching…' : 'Search'}
            </button>
            {searchStatus && <span role="status">{searchStatus}</span>}
            {results.map((r) => (
              <button
                type="button"
                key={r.label}
                onClick={() => {
                  setView({ center: r.point, zoom: 17 });
                  setResults([]);
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="delivery-map-controls">
            {!overview && (
              <div className="delivery-map-mode" role="group" aria-label="Map editing mode">
                <button
                  type="button"
                  aria-pressed={mode === 'navigate'}
                  onClick={() => setMode('navigate')}
                >
                  Navigate
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'draw'}
                  onClick={() => setMode('draw')}
                  disabled={!editing}
                >
                  Draw boundary
                </button>
              </div>
            )}
            <div className="delivery-map-zoom" role="group" aria-label="Map zoom">
              <button
                type="button"
                aria-label="Zoom out"
                disabled={view.zoom <= 3}
                onClick={() => zoomBy(-1)}
              >
                −
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                disabled={view.zoom >= 18}
                onClick={() => zoomBy(1)}
              >
                +
              </button>
            </div>
            <button
              type="button"
              onClick={() => setView(fit(restaurant ? [...allPoints, restaurant] : allPoints))}
            >
              Fit zones
            </button>
            {restaurant && (
              <button type="button" onClick={() => setView({ center: restaurant, zoom: 16 })}>
                Restaurant
              </button>
            )}
            {onUseCenter && (
              <button type="button" onClick={() => onUseCenter(view.center)}>
                Use map centre
              </button>
            )}
            {!expanded && !overview && (
              <button
                type="button"
                className="delivery-map-expand"
                onClick={() => setExpanded(true)}
              >
                Expand map
              </button>
            )}
          </div>
          <p className="delivery-map-hint">
            {mode === 'draw'
              ? 'Tap empty map to add points. Drag a point to move it; drag the map or pinch to navigate.'
              : overview
                ? 'Drag the map or search for a place.'
                : editing
                  ? 'Drag to move the map. Select Draw boundary to add points.'
                  : 'Drag the map or choose Edit boundary to change the shape.'}{' '}
            Use scroll or pinch to zoom.
          </p>
        </>
      )}
      {key ? (
        <div
          className="delivery-map"
          ref={mapRef}
          role="group"
          aria-label="Delivery area map"
          tabIndex={0}
          data-mode={mode}
          data-center={`${view.center.longitude},${view.center.latitude}`}
          data-zoom={view.zoom}
          data-map-ready={mapReady}
          data-dragging={!!preview}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={(event) => pointerEnd(event)}
          onPointerCancel={(event) => pointerEnd(event, true)}
          onLostPointerCapture={(event) => pointerEnd(event, true)}
          onKeyDown={(event) => {
            const actions: Record<string, () => void> = {
              ArrowUp: () => panBy(0, -100),
              ArrowDown: () => panBy(0, 100),
              ArrowLeft: () => panBy(-100, 0),
              ArrowRight: () => panBy(100, 0),
              '+': () => zoomBy(1),
              '=': () => zoomBy(1),
              '-': () => zoomBy(-1),
            };
            if (actions[event.key]) {
              event.preventDefault();
              actions[event.key]!();
            }
          }}
        >
          <div className="delivery-tile-layer" aria-hidden="true" style={{ transform: preview }}>
            {renderedTiles.map((tile) => {
              const r = tileRectangle(tile, view.zoom, origin.x, origin.y, width, height);
              return (
                <img
                  key={tile.id}
                  data-tile-id={tile.id}
                  data-ready={tileStatus[tile.id]?.ready === true}
                  src={`https://maps.geoapify.com/v1/tile/osm-bright/${tile.id}.png?apiKey=${encodeURIComponent(key)}`}
                  alt=""
                  draggable={false}
                  referrerPolicy="origin"
                  style={{
                    left: `${r.left}%`,
                    top: `${r.top}%`,
                    width: `${r.width}%`,
                    height: `${r.height}%`,
                    visibility: tileStatus[tile.id]?.ready ? 'visible' : 'hidden',
                  }}
                  onLoad={(e) =>
                    recordTile(
                      tile,
                      e.currentTarget.naturalWidth === 256 && e.currentTarget.naturalHeight === 256,
                    )
                  }
                  onError={() => recordTile(tile, false)}
                />
              );
            })}
          </div>
          {hasImagery && (
            <svg
              viewBox={`0 0 ${width} ${height}`}
              aria-label={
                editing && mode === 'draw' && mapReady
                  ? 'Click to add boundary point'
                  : 'Navigate delivery map'
              }
              style={{ transform: preview }}
            >
              {restaurant && (
                <g
                  transform={`translate(${toScreen(restaurant)}) scale(${markerScale})`}
                  pointerEvents="none"
                  aria-label="Restaurant location"
                >
                  <path
                    d="M0 0 L-12 -20 A14 14 0 1 1 12 -20 Z"
                    fill="#222"
                    stroke="#fff"
                    strokeWidth="2"
                  />
                  <path
                    d="M-5 -30 v8 M-8 -30 v4 q0 3 3 3 q3 0 3 -3 v-4 M-5 -22 v10 M5 -30 q-4 3 -4 9 h4 v9"
                    stroke="#fff"
                    strokeWidth="1.8"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <title>Restaurant location</title>
                </g>
              )}
              {others.map((zone) => {
                const color = zoneColor(zone.id);
                const label = `${zone.name} · ${zone.active ? 'Available' : 'Unavailable'} · ${formatZoneFee(zone.feeMinor)} EGP`;
                return (
                  <polygon
                    key={zone.id}
                    data-zone-id={zone.id}
                    aria-label={label}
                    tabIndex={mode === 'navigate' ? 0 : -1}
                    points={zone.boundary!.points.map(toScreen).join(' ')}
                    fill={color}
                    fillOpacity={zone.active ? 0.22 : 0.09}
                    stroke={color}
                    strokeWidth={focusedZone === zone.id ? 4 : 2.5}
                    strokeDasharray={zone.active ? undefined : '6 4'}
                    vectorEffect="non-scaling-stroke"
                    onPointerEnter={() => setFocusedZone(zone.id)}
                    onPointerLeave={() => setFocusedZone(null)}
                    onFocus={() => setFocusedZone(zone.id)}
                    onBlur={() => setFocusedZone(null)}
                  >
                    <title>{label}</title>
                  </polygon>
                );
              })}
              <polygon
                points={coords.join(' ')}
                fill={draftColor}
                fillOpacity={0.24}
                stroke={
                  value &&
                  points.length >= 3 &&
                  !validDeliveryPolygon({ kind: 'POLYGON', points: displayPoints })
                    ? '#b91c1c'
                    : draftColor
                }
                strokeWidth="2.5"
                strokeDasharray={active ? undefined : '6 4'}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              {coords.map((point, index) => {
                const [cx, cy] = point.split(',');
                return (
                  <circle
                    key={index}
                    cx={cx}
                    cy={cy}
                    r={editing && mode === 'draw' ? 8 * markerScale : 5}
                    fill={draftColor}
                    stroke="white"
                    strokeWidth={editing && mode === 'draw' ? 1.8 * markerScale : 1.5}
                    data-vertex-index={index}
                    aria-label={`Boundary point ${index + 1}`}
                    pointerEvents={editing && mode === 'draw' && mapReady ? 'all' : 'none'}
                    className={editing && mode === 'draw' ? 'delivery-map-vertex' : undefined}
                  />
                );
              })}
            </svg>
          )}
          {hasImagery && mapInfo && (
            <div className="delivery-map-label" role="status">
              {mapInfo.name} · {mapInfo.active ? 'Available' : 'Unavailable'} ·{' '}
              {formatZoneFee(mapInfo.feeMinor)} EGP
            </div>
          )}
          {!mapReady && (
            <div
              className="delivery-map-status"
              data-partial={hasImagery}
              role={mapFailed ? 'alert' : 'status'}
            >
              {mapFailed
                ? 'Map unavailable. Enter verified coordinates below or use a manual zone.'
                : 'Loading street map…'}
            </div>
          )}
        </div>
      ) : (
        <p>Map not connected. Enter verified coordinates below or use a manual zone.</p>
      )}
      {key && (
        <p className="delivery-map-attribution">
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
      {key && (
        <div className="delivery-map-legend" aria-label="Mapped delivery zones">
          <span className="delivery-map-legend-title">Mapped zones</span>
          {!overview && (
            <span className="delivery-map-legend-item">
              <i style={{ borderColor: draftColor, background: draftColor }} data-active={active} />
              {draftName?.trim() || 'This boundary'} (draft)
              {draftFee !== undefined && parseZoneFee(draftFee) !== null
                ? ` · ${formatZoneFee(parseZoneFee(draftFee)!)} EGP`
                : ''}
            </span>
          )}
          {others.map((zone) => (
            <button
              type="button"
              className="delivery-map-legend-item"
              key={zone.id}
              onFocus={() => setFocusedZone(zone.id)}
              onBlur={() => setFocusedZone(null)}
              onMouseEnter={() => setFocusedZone(zone.id)}
              onMouseLeave={() => setFocusedZone(null)}
              onClick={() => {
                setFocusedZone(zone.id);
                setView(fit(zone.boundary!.points));
              }}
            >
              <i
                style={{ borderColor: zoneColor(zone.id), background: zoneColor(zone.id) }}
                data-active={zone.active}
              />
              <span>
                {zone.name}
                <small>
                  {zone.active ? 'Available' : 'Unavailable'} · {formatZoneFee(zone.feeMinor)} EGP
                </small>
              </span>
            </button>
          ))}
          {others.length > 0 && (
            <small>
              Overlapping areas are not a delivery guarantee. The server verifies coverage and
              price.
            </small>
          )}
        </div>
      )}
      {!overview && value && (
        <div className="delivery-boundary-progress">
          <p role="status">
            {points.length < 3
              ? `${points.length} of 3 points needed`
              : !valid
                ? 'Boundary is invalid: remove duplicates, crossing edges or overlapping segments.'
                : editing
                  ? points.length === 100
                    ? '100 points · Maximum reached. Finish drawing or remove a point.'
                    : `${points.length} points · Keep drawing or finish`
                  : `Boundary ready · ${points.length} points`}
          </p>
          {overlapping.length > 0 && (
            <p className="delivery-boundary-warning" role="status">
              Overlaps {overlapping.map((zone) => zone.name).join(', ')} or shares a boundary. The
              server verifies coverage and price; review the other zones.
            </p>
          )}
          {editing ? (
            <div className="delivery-boundary-point-actions">
              <button type="button" disabled={!history.length} onClick={undo}>
                Undo point
              </button>
              <button
                type="button"
                className="admin-primary-button"
                disabled={!valid}
                onPointerDown={(event) => {
                  if (event.pointerType === 'touch') {
                    finishTouch.current =
                      event.isPrimary && !finishTouch.current
                        ? { id: event.pointerId, x: event.clientX, y: event.clientY }
                        : null;
                  }
                }}
                onPointerCancel={() => {
                  finishTouch.current = null;
                }}
                onPointerUp={(event) => {
                  // A touch drag can suppress the next synthetic click on Chromium.
                  // A short, uncancelled tap on this action is safe and idempotent.
                  const tap = finishTouch.current;
                  finishTouch.current = null;
                  if (
                    event.pointerType !== 'touch' ||
                    tap?.id !== event.pointerId ||
                    Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 8
                  )
                    return;
                  const box = event.currentTarget.getBoundingClientRect();
                  if (
                    event.clientX < box.left ||
                    event.clientX > box.right ||
                    event.clientY < box.top ||
                    event.clientY > box.bottom
                  )
                    return;
                  event.preventDefault();
                  finish();
                }}
                onClick={finish}
              >
                Finish drawing
              </button>
            </div>
          ) : (
            <button type="button" className="admin-secondary-button" onClick={begin}>
              Edit boundary
            </button>
          )}
        </div>
      )}
    </div>
  );
  if (overview) return mapWorkspace;
  const coordinateEditor = (
    <>
      {' '}
      {editing && (
        <div className="delivery-coordinate-fields">
          <label className="admin-field">
            Latitude
            <input value={lat} inputMode="decimal" onChange={(e) => setLat(e.target.value)} />
          </label>
          <label className="admin-field">
            Longitude
            <input value={lng} inputMode="decimal" onChange={(e) => setLng(e.target.value)} />
          </label>
          <button
            type="button"
            className="admin-secondary-button"
            disabled={
              points.length >= 100 ||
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
              setView((v) => ({ ...v, center: point }));
              setLat('');
              setLng('');
            }}
          >
            Add point
          </button>
        </div>
      )}
      <ol className="delivery-boundary-points">
        {points.map((point, index) => (
          <li key={index}>
            {point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}{' '}
            {editing && (
              <span className="delivery-boundary-point-actions">
                <button
                  type="button"
                  aria-label={`Insert point after ${index + 1}`}
                  disabled={points.length < 2 || points.length >= 100}
                  onClick={() => insertAfter(index)}
                >
                  Insert after
                </button>
                <button
                  type="button"
                  aria-label={`Remove point ${index + 1}`}
                  onClick={() => applyPoints(points.filter((_, i) => i !== index))}
                >
                  Remove
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>{' '}
    </>
  );
  return (
    <fieldset className="delivery-boundary" disabled={disabled}>
      <legend>Zone coverage</legend>
      <label>
        <input
          type="radio"
          name="zone-coverage"
          checked={!value}
          onChange={() => {
            onEditingChange?.(false);
            setMode('navigate');
            setHistory([]);
            onChange(null);
          }}
        />{' '}
        Manual zone (Operations only)
      </label>
      <label>
        <input
          type="radio"
          name="zone-coverage"
          checked={!!value}
          onChange={() => {
            setMode('navigate');
            onEditingChange?.(true);
            setHistory([]);
            onChange({ kind: 'POLYGON', points: [] });
          }}
        />{' '}
        Map delivery area
      </label>
      {value && (
        <>
          <p>3 minimum, up to 100 points</p>
          {expanded ? (
            <dialog
              ref={dialogRef}
              className="delivery-map-dialog"
              aria-label="Delivery zone map workspace"
              onCancel={() => setExpanded(false)}
            >
              <div className="delivery-map-dialog-header">
                <h2>Delivery area map</h2>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="Close large map"
                >
                  Close map
                </button>
              </div>
              {mapWorkspace}
              {coordinateEditor}
            </dialog>
          ) : (
            mapWorkspace
          )}
          {!expanded && coordinateEditor}
        </>
      )}
    </fieldset>
  );
}
