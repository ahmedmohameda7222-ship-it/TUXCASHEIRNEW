import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  parseDeliveryLocation,
  EGYPT_REVERSE_STREET_LIMIT,
  selectEgyptReverseStreet,
  selectEgyptReverseArea,
  type EgyptReverseArea,
  type EgyptReverseStreet,
  selectPosDeliveryZone,
  type DeliveryLocation,
  type DeliveryZone,
} from '@tux/domain';
import { formatMoneyMinor } from './ordersView';
import './posDeliveryMap.css';

const WIDTH = 640,
  HEIGHT = 520;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
type Pixel = { x: number; y: number };
type View = { center: DeliveryLocation; zoom: number };
function project(p: DeliveryLocation, zoom: number): Pixel {
  const scale = 256 * 2 ** zoom;
  const sin = Math.sin((clamp(p.latitude, -85, 85) * Math.PI) / 180);
  return {
    x: ((p.longitude + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}
function unproject(p: Pixel, zoom: number): DeliveryLocation {
  const scale = 256 * 2 ** zoom;
  return {
    longitude: clamp(Number(((p.x / scale) * 360 - 180).toFixed(6)), -180, 180),
    latitude: clamp(
      Number(
        ((Math.atan(Math.sinh(Math.PI * (1 - (2 * p.y) / scale))) * 180) / Math.PI).toFixed(6),
      ),
      -85,
      85,
    ),
  };
}
function color(id: string) {
  let hash = 0;
  for (const c of id) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  return `hsl(${(hash * 137.508) % 360} 75% 33%)`;
}
function fit(zones: readonly DeliveryZone[], restaurant: DeliveryLocation | null): View {
  const points = [
    ...zones.flatMap((z) => (z.active ? (z.boundary?.points ?? []) : [])),
    ...(restaurant ? [restaurant] : []),
  ];
  if (!points.length) return { center: { latitude: 30.0444, longitude: 31.2357 }, zoom: 13 };
  if (points.length === 1) return { center: points[0]!, zoom: 15 };
  const coords = points.map((p) => project(p, 0));
  const xs = coords.map((p) => p.x),
    ys = coords.map((p) => p.y);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  return {
    center: unproject({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, 0),
    zoom: clamp(
      Math.floor(
        Math.log2(Math.min(520 / Math.max(maxX - minX, 1e-10), 340 / Math.max(maxY - minY, 1e-10))),
      ),
      3,
      16,
    ),
  };
}
function moved(view: View, dx: number, dy: number): View {
  const c = project(view.center, view.zoom);
  return { ...view, center: unproject({ x: c.x - dx, y: c.y - dy }, view.zoom) };
}
const origin = import.meta.env.VITE_GEOAPIFY_API_KEY as string | undefined;
export type PosAddressResult = { label: string; point: DeliveryLocation };
type ReverseAddress = EgyptReverseStreet;
type ReverseLookup = {
  key: string;
  status: 'loading' | 'ready' | 'area' | 'unavailable';
  area?: EgyptReverseArea;
  address?: ReverseAddress;
};

function normalizeEgyptAddress(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[٠-٩۰-۹]/g, (digit) =>
      String(digit.charCodeAt(0) >= 1776 ? digit.charCodeAt(0) - 1776 : digit.charCodeAt(0) - 1632),
    )
    .replace(/\p{Mark}|\u0640/gu, '')
    .replace(/(^|\s)ش\.?(?=\s)/g, '$1شارع')
    .replace(/\s+/g, ' ')
    .trim();
}
function comparisonWords(value: string): string[] {
  return normalizeEgyptAddress(value)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 || /^\d+$/.test(word));
}
export function likelyPosAddressMatch(query: string, label: string): boolean {
  const tokens = comparisonWords(query);
  const labelTokens = new Set(comparisonWords(label));
  return tokens.length > 0 && tokens.every((token) => labelTokens.has(token));
}
export function egyptAddressQueries(text: string): string[] {
  const exact = text.trim();
  const normalized = normalizeEgyptAddress(exact);
  const words = normalized
    .replace(/[،,;؛]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const clauses = normalized
    .split(/[،,;؛]/)
    .map((part) => part.trim())
    .filter(Boolean);
  // Search a named road separately from a compound, building number or district.
  // Never assume a broad match is the actual customer building.
  const roadStart = words.findIndex((word) => /^(شارع|طريق|محور|ميدان|كورنيش)$/.test(word));
  let road = '';
  if (roadStart >= 0) {
    const rest = words.slice(roadStart + 1);
    const locality = rest.findIndex((word) =>
      /^(زهراء|مدينة|مدينه|حي|حى|منطقة|منطقه|القاهرة|القاهره|الإسكندرية|الاسكندرية|اسكندرية|مصر)$/.test(
        word,
      ),
    );
    const roadWords = locality > 0 ? rest.slice(0, locality) : rest.slice(0, 3);
    if (roadWords.length > 0) road = [words[roadStart], ...roadWords].join(' ');
  }
  const broader =
    clauses.length > 1
      ? clauses.at(-1)!
      : words.length >= 4
        ? words.slice(-3).join(' ')
        : words.length >= 3 && /^\d+$/.test(words[0]!)
          ? words.slice(1).join(' ')
          : '';
  return [
    ...new Set([exact, normalized, road, broader].filter((value) => value.length >= 3)),
  ].slice(0, 4);
}
export const parsePosReverseAddress = selectEgyptReverseStreet;

export function parsePosSearchResults(raw: unknown): PosAddressResult[] {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { features?: unknown }).features))
    return [];
  const features = (raw as { features: unknown[] }).features;
  return features
    .flatMap((f) => {
      try {
        const p = (f as { properties: Record<string, unknown> }).properties;
        if (typeof p?.formatted !== 'string' || !p.formatted.trim()) return [];
        return [
          {
            label: p.formatted,
            point: parseDeliveryLocation({ latitude: p.lat, longitude: p.lon }),
          },
        ];
      } catch {
        return [];
      }
    })
    .slice(0, 5);
}
export function PosDeliveryMap({
  zones,
  restaurant,
  address,
  initial,
  onConfirm,
  onClose,
}: {
  zones: readonly DeliveryZone[];
  restaurant: DeliveryLocation | null;
  address: string;
  initial: DeliveryLocation | null;
  onConfirm: (point: DeliveryLocation, address: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(() =>
    initial ? { center: initial, zoom: 16 } : fit(zones, restaurant),
  );
  const [selected, setSelected] = useState(Boolean(initial));
  const [addressNeedsReview, setAddressNeedsReview] = useState(false);
  const [addressAcknowledged, setAddressAcknowledged] = useState(false);
  function selectMovedPin() {
    setSelected(true);
    setAddressNeedsReview(true);
    setAddressAcknowledged(false);
    abort.current?.abort();
    abort.current = null;
    setResults([]);
    setLoading(false);
    setNotice('');
  }
  const [tileStates, setTileStates] = useState<Record<string, boolean>>({});
  function recordTile(id: string, ready: boolean) {
    setTileStates((previous) =>
      Object.fromEntries([
        ...Object.entries(previous)
          .filter(([key]) => key !== id)
          .slice(-99),
        [id, ready],
      ]),
    );
  }
  const [confirmedAddress, setConfirmedAddress] = useState(address);
  const [query, setQuery] = useState(address),
    [results, setResults] = useState<PosAddressResult[]>([]),
    [loading, setLoading] = useState(false),
    [notice, setNotice] = useState('');
  const [broaderSearch, setBroaderSearch] = useState(false);
  const [reverseLookup, setReverseLookup] = useState<ReverseLookup | null>(null);
  const [reverseRetry, setReverseRetry] = useState(0);
  const manualAddress = useRef(Boolean(address.trim()));
  const searchOwnsAddress = useRef(!address.trim());
  const reverseCache = useRef(new Map<string, ReverseAddress>());
  const pinKey = `${view.center.latitude},${view.center.longitude}`;
  const currentReverse = reverseLookup?.key === pinKey ? reverseLookup : null;
  const dialog = useRef<HTMLDialogElement>(null),
    viewport = useRef<HTMLDivElement>(null),
    abort = useRef<AbortController | null>(null);
  const pointers = useRef(new Map<number, Pixel>());
  const gesture = useRef<{
    view: View;
    start: Pixel;
    pinchDistance: number;
    pinch: boolean;
    moved: boolean;
  } | null>(null);
  useEffect(() => {
    dialog.current?.showModal();
    return () => {
      abort.current?.abort();
      abort.current = null;
    };
  }, []);
  useEffect(() => {
    if (!selected || !origin) return;
    const controller = new AbortController();
    let active = true;
    const cached = reverseCache.current.get(pinKey);
    function apply(result: ReverseAddress) {
      if (!active) return;
      setReverseLookup({ key: pinKey, status: 'ready', address: result });
      if (!manualAddress.current) {
        setConfirmedAddress(result.label);
        setAddressNeedsReview(true);
        setAddressAcknowledged(false);
      }
    }
    if (cached) {
      apply(cached);
      return;
    }
    setReverseLookup({ key: pinKey, status: 'loading' });
    setConfirmedAddress((previous) => (manualAddress.current ? previous : ''));
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const debounce = setTimeout(async () => {
      timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const url = new URL('https://api.geoapify.com/v1/geocode/reverse');
        url.searchParams.set('lat', String(view.center.latitude));
        url.searchParams.set('lon', String(view.center.longitude));
        url.searchParams.set('type', 'street');
        url.searchParams.set('lang', 'ar');
        url.searchParams.set('limit', EGYPT_REVERSE_STREET_LIMIT);
        url.searchParams.set('apiKey', origin);
        const response = await fetch(url, {
          signal: controller.signal,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'origin',
        });
        if (!response.ok) throw Error('reverse lookup');
        const payload: unknown = await response.json();
        if (!active) return;
        const result = parsePosReverseAddress(payload);
        if (controller.signal.aborted || !result) {
          const area = controller.signal.aborted ? null : selectEgyptReverseArea(payload);
          setReverseLookup(
            area ? { key: pinKey, status: 'area', area } : { key: pinKey, status: 'unavailable' },
          );
          return;
        }
        reverseCache.current.set(pinKey, result);
        if (reverseCache.current.size > 24) {
          const oldest = reverseCache.current.keys().next().value;
          if (oldest !== undefined) reverseCache.current.delete(oldest);
        }
        apply(result);
      } catch {
        if (active) setReverseLookup({ key: pinKey, status: 'unavailable' });
      } finally {
        if (timeout !== null) clearTimeout(timeout);
      }
    }, 450);
    return () => {
      active = false;
      clearTimeout(debounce);
      if (timeout !== null) clearTimeout(timeout);
      controller.abort();
    };
  }, [selected, pinKey, view.center.latitude, view.center.longitude, reverseRetry]);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((v) => ({ ...v, zoom: clamp(v.zoom + (e.deltaY < 0 ? 1 : -1), 3, 18) }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * WIDTH) / r.width,
      y: ((e.clientY - r.top) * HEIGHT) / r.height,
    };
  };
  function pointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    pointers.current.set(e.pointerId, p);
    const v = [...pointers.current.values()];
    if (v.length === 1)
      gesture.current = { view, start: p, pinchDistance: 0, pinch: false, moved: false };
    else if (v.length === 2)
      gesture.current = {
        view,
        start: { x: (v[0]!.x + v[1]!.x) / 2, y: (v[0]!.y + v[1]!.y) / 2 },
        pinchDistance: Math.hypot(v[0]!.x - v[1]!.x, v[0]!.y - v[1]!.y),
        pinch: true,
        moved: true,
      };
  }
  function pointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    const p = point(e),
      g = gesture.current;
    pointers.current.set(e.pointerId, p);
    const v = [...pointers.current.values()];
    if (v.length === 2 && g.pinch) {
      const center = { x: (v[0]!.x + v[1]!.x) / 2, y: (v[0]!.y + v[1]!.y) / 2 };
      const distance = Math.hypot(v[0]!.x - v[1]!.x, v[0]!.y - v[1]!.y);
      const zoom = clamp(
        g.view.zoom + Math.round(Math.log2(distance / Math.max(g.pinchDistance, 1))),
        3,
        18,
      );
      setView({ ...moved(g.view, center.x - g.start.x, center.y - g.start.y), zoom });
      selectMovedPin();
    } else if (v.length === 1 && !g.pinch) {
      const dx = p.x - g.start.x,
        dy = p.y - g.start.y;
      if (Math.hypot(dx, dy) > 3) g.moved = true;
      if (g.moved) {
        setView(moved(g.view, dx, dy));
        selectMovedPin();
      }
    }
  }
  function pointerUp(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!pointers.current.has(e.pointerId)) return;
    const p = point(e);
    pointers.current.delete(e.pointerId);
    if (g && !g.pinch && !g.moved) {
      setView(moved(g.view, WIDTH / 2 - p.x, HEIGHT / 2 - p.y));
      selectMovedPin();
    }
    if (!pointers.current.size) gesture.current = null;
  }
  async function search() {
    abort.current?.abort();
    const text = query.trim();
    if (!origin || text.length < 3) {
      setNotice('Enter at least 3 characters to search.');
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setResults([]);
    setNotice('');
    try {
      let next: PosAddressResult[] = [];
      let broader = false;
      const candidates = egyptAddressQueries(text);
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        for (const [index, candidate] of candidates.entries()) {
          const url = new URL('https://api.geoapify.com/v1/geocode/search');
          url.searchParams.set('text', candidate);
          url.searchParams.set('filter', 'countrycode:eg');
          url.searchParams.set('limit', '5');
          url.searchParams.set('lang', /\p{Script=Arabic}/u.test(candidate) ? 'ar' : 'en');
          if (restaurant)
            url.searchParams.set(
              'bias',
              `proximity:${restaurant.longitude},${restaurant.latitude}`,
            );
          url.searchParams.set('apiKey', origin);
          const response = await fetch(url, {
            signal: controller.signal,
            credentials: 'omit',
            referrerPolicy: 'origin',
          });
          if (!response.ok) throw new Error('lookup');
          const found = parsePosSearchResults(await response.json());
          if (controller.signal.aborted) return;
          const preferred = found.filter((item) => likelyPosAddressMatch(candidate, item.label));
          const combined = [...preferred, ...next, ...found];
          next = combined
            .filter(
              (item, i) =>
                combined.findIndex(
                  (other) =>
                    other.label === item.label &&
                    other.point.latitude === item.point.latitude &&
                    other.point.longitude === item.point.longitude,
                ) === i,
            )
            .slice(0, 5);
          if (preferred.length) {
            broader =
              index > 0 || !preferred.some((item) => likelyPosAddressMatch(text, item.label));
            break;
          }
          broader = true;
        }
      } catch (error) {
        if (!next.length || controller.signal.aborted) throw error;
        broader = true;
      } finally {
        clearTimeout(timeout);
      }
      if (!controller.signal.aborted) {
        setResults(next);
        setBroaderSearch(broader);
        setNotice(
          next.length
            ? broader
              ? 'Nearby matches found. Check the exact location with the customer.'
              : ''
            : 'No matching address. Move the pin manually or choose a zone without a map.',
        );
      }
    } catch {
      if (abort.current === controller)
        setNotice(
          'Address search unavailable. Move the pin manually or choose a zone without a map.',
        );
    } finally {
      if (abort.current === controller) setLoading(false);
    }
  }
  const center = project(view.center, view.zoom);
  const centerTile = `${view.zoom}/${Math.floor(center.x / 256)}/${Math.floor(center.y / 256)}`;
  const tileReady = tileStates[centerTile] === true;
  const tileError = tileStates[centerTile] === false;
  const pixels = (p: DeliveryLocation) => {
    const a = project(p, view.zoom);
    return { x: a.x - center.x + WIDTH / 2, y: a.y - center.y + HEIGHT / 2 };
  };
  const visibleZones = zones.filter((z) => z.active && z.boundary && !z.customFeeAllowed);
  const match = selected ? selectPosDeliveryZone(zones, view.center) : null;
  const tiles: { x: number; y: number; id: string }[] = [];
  if (origin) {
    const max = 2 ** view.zoom - 1;
    for (
      let y = Math.max(0, Math.floor((center.y - HEIGHT / 2) / 256));
      y <= Math.min(max, Math.floor((center.y + HEIGHT / 2) / 256));
      y++
    )
      for (
        let x = Math.max(0, Math.floor((center.x - WIDTH / 2) / 256));
        x <= Math.min(max, Math.floor((center.x + WIDTH / 2) / 256));
        x++
      )
        tiles.push({ x, y, id: `${view.zoom}/${x}/${y}` });
  }
  return (
    <dialog
      ref={dialog}
      className="pos-delivery-map-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-label="Delivery location"
    >
      <header>
        <div>
          <h2>Delivery location</h2>
          <p>Search the address, then confirm the customer's location on the map.</p>
        </div>
        <button type="button" className="secondary-action" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="pos-map-search">
        <label>
          Search address
          <input
            value={query}
            dir="auto"
            onChange={(e) => {
              setQuery(e.target.value);
              if (searchOwnsAddress.current) {
                manualAddress.current = Boolean(e.target.value.trim());
                setConfirmedAddress(e.target.value);
              }
              setSelected(false);
              abort.current?.abort();
              abort.current = null;
              setResults([]);
              setLoading(false);
              setNotice('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void search();
              }
            }}
            disabled={!origin}
          />
        </label>
        <button
          type="button"
          className="secondary-action"
          onClick={() => void search()}
          disabled={!origin || loading}
        >
          {' '}
          {loading ? 'Searching…' : 'Search'}
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {results.length > 0 && (
        <ul className="pos-map-results">
          {results.map((r, i) => (
            <li key={`${r.label}-${i}`}>
              <button
                type="button"
                onClick={() => {
                  setView({ center: r.point, zoom: 16 });
                  setSelected(true);
                  const original = confirmedAddress.trim() || query.trim();
                  const needsReview = broaderSearch || (original !== '' && original !== r.label);
                  manualAddress.current = Boolean(original);
                  searchOwnsAddress.current = false;
                  setAddressNeedsReview(needsReview);
                  setAddressAcknowledged(false);
                  setConfirmedAddress(original || r.label);
                  setResults([]);
                  setNotice('');
                }}
              >
                {r.label}
              </button>
              <small>
                {selectPosDeliveryZone(zones, r.point)?.name ?? 'Outside mapped delivery zones'}
              </small>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <div className="pos-map-nearby" aria-live="polite">
          {currentReverse?.status === 'ready' && currentReverse.address ? (
            <>
              <div>
                <strong>Nearest mapped street (approximate)</strong>
                <p dir="auto">{currentReverse.address.label}</p>
                <small>About {currentReverse.address.distance} m from the pin.</small>
              </div>
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  if (!currentReverse.address) return;
                  manualAddress.current = false;
                  searchOwnsAddress.current = false;
                  setConfirmedAddress(currentReverse.address.label);
                  setAddressNeedsReview(true);
                  setAddressAcknowledged(false);
                }}
              >
                Use street suggestion
              </button>
            </>
          ) : currentReverse?.status === 'area' && currentReverse.area ? (
            <div>
              <strong>Nearby mapped area only (approximate)</strong>
              <p dir="auto">{currentReverse.area.label}</p>
              <small>
                No reliable street was found. Keep the pin and enter the exact address manually.
              </small>
            </div>
          ) : !origin || currentReverse?.status === 'unavailable' ? (
            <>
              <p>
                No reliable nearby street was found. Keep the pin and enter the customer's exact
                address manually.
              </p>
              {origin && (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => setReverseRetry((n) => n + 1)}
                >
                  Retry address lookup
                </button>
              )}
            </>
          ) : (
            <p>Looking for a nearby mapped street…</p>
          )}
        </div>
      )}
      <div className="pos-map-frame">
        <div
          ref={viewport}
          className="pos-map-viewport"
          role="region"
          aria-label="Interactive delivery zone map"
          tabIndex={0}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={() => {
            pointers.current.clear();
            gesture.current = null;
          }}
          onKeyDown={(e) => {
            const delta: Record<string, Pixel> = {
              ArrowLeft: { x: 50, y: 0 },
              ArrowRight: { x: -50, y: 0 },
              ArrowUp: { x: 0, y: 50 },
              ArrowDown: { x: 0, y: -50 },
            };
            if (delta[e.key]) {
              e.preventDefault();
              const p = delta[e.key]!;
              setView((v) => moved(v, p.x, p.y));
              selectMovedPin();
            }
          }}
        >
          {tiles.map((t) => (
            <img
              alt=""
              draggable={false}
              key={t.id}
              src={`https://maps.geoapify.com/v1/tile/osm-bright/${t.id}.png?apiKey=${encodeURIComponent(origin!)}`}
              referrerPolicy="origin"
              onLoad={() => recordTile(t.id, true)}
              onError={() => recordTile(t.id, false)}
              style={{
                left: `${((t.x * 256 - center.x + WIDTH / 2) / WIDTH) * 100}%`,
                top: `${((t.y * 256 - center.y + HEIGHT / 2) / HEIGHT) * 100}%`,
                width: `${(256 / WIDTH) * 100}%`,
                height: `${(256 / HEIGHT) * 100}%`,
              }}
            />
          ))}
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
            {visibleZones.map((z) => {
              const p = z.boundary!.points.map(pixels);
              const x = p.reduce((s, p) => s + p.x, 0) / p.length,
                y = p.reduce((s, p) => s + p.y, 0) / p.length;
              return (
                <g key={z.id}>
                  <polygon
                    points={p.map((p) => `${p.x},${p.y}`).join(' ')}
                    fill={color(z.id)}
                    fillOpacity=".23"
                    stroke={color(z.id)}
                    strokeWidth="2"
                  />
                  <text
                    className="pos-zone-svg-label"
                    x={x}
                    y={y}
                    textAnchor="middle"
                    fill={color(z.id)}
                    stroke="#fff"
                    strokeWidth="3"
                    paintOrder="stroke"
                    fontWeight="700"
                    fontSize="12"
                  >
                    {z.name} · {formatMoneyMinor(z.feeMinor)}
                  </text>
                </g>
              );
            })}
            {restaurant &&
              (() => {
                const p = pixels(restaurant);
                return (
                  <g transform={`translate(${p.x},${p.y})`}>
                    <circle r="11" fill="#222" stroke="#fff" strokeWidth="2" />
                    <path
                      d="M-5 -3H5V5H-5Z M-6 -3L0 -8L6 -3"
                      fill="none"
                      stroke="white"
                      strokeWidth="1.5"
                    />
                    <text
                      y="24"
                      textAnchor="middle"
                      fill="#222"
                      stroke="white"
                      strokeWidth="3"
                      paintOrder="stroke"
                      fontSize="12"
                      fontWeight="700"
                    >
                      Restaurant
                    </text>
                  </g>
                );
              })()}
            <g transform={`translate(${WIDTH / 2},${HEIGHT / 2})`}>
              <path
                d="M0 0C-22 -24 -20 -45 0 -45S22 -24 0 0Z"
                fill="#c12832"
                stroke="white"
                strokeWidth="2"
              />
              <circle cy="-31" r="6" fill="white" />
            </g>
          </svg>
          {visibleZones.map((z) => {
            const points = z.boundary!.points.map(pixels);
            const x = points.reduce((sum, p) => sum + p.x, 0) / points.length,
              y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
            return x >= 0 && x <= WIDTH && y >= 0 && y <= HEIGHT ? (
              <span
                aria-hidden="true"
                key={z.id}
                className="pos-zone-map-label"
                style={{
                  left: `${(x / WIDTH) * 100}%`,
                  top: `${(y / HEIGHT) * 100}%`,
                  color: color(z.id),
                }}
              >
                {z.name} · {formatMoneyMinor(z.feeMinor)}
              </span>
            ) : null;
          })}
        </div>
        <div className="pos-map-zoom">
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setView((v) => ({ ...v, zoom: Math.min(v.zoom + 1, 18) }))}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setView((v) => ({ ...v, zoom: Math.max(v.zoom - 1, 3) }))}
          >
            −
          </button>
        </div>
        <small className="pos-map-attribution">
          {origin ? '© OpenStreetMap contributors · Geoapify' : ''}
        </small>
      </div>
      {!origin || (tileError && !tileReady) ? (
        <p role="status">
          Map tiles unavailable. You can close the map and select a known zone manually.
        </p>
      ) : null}
      <ul className="pos-map-legend">
        {visibleZones.map((z) => (
          <li key={z.id}>
            <span style={{ background: color(z.id) }} />
            {z.name}
            <strong>{formatMoneyMinor(z.feeMinor)}</strong>
          </li>
        ))}
      </ul>
      <p role="status" className={selected ? (match ? 'pos-map-covered' : 'pos-map-outside') : ''}>
        {!selected
          ? 'Move the pin or select an address.'
          : match
            ? `${match.name} · ${formatMoneyMinor(match.feeMinor)}`
            : 'Out of delivery area'}
      </p>
      <label className="field-stack">
        Full delivery address (confirm with customer)
        <textarea
          value={confirmedAddress}
          dir="auto"
          onChange={(event) => {
            manualAddress.current = true;
            searchOwnsAddress.current = false;
            setConfirmedAddress(event.target.value);
            setAddressNeedsReview(true);
            setAddressAcknowledged(false);
          }}
        />
      </label>
      {addressNeedsReview ? (
        <label className="pos-map-address-confirmation">
          <input
            type="checkbox"
            checked={addressAcknowledged}
            onChange={(event) => setAddressAcknowledged(event.target.checked)}
          />
          I confirmed this address matches the pin with the customer.
        </label>
      ) : null}
      <footer>
        <button type="button" className="secondary-action" onClick={onClose}>
          {initial ? 'Back' : 'Choose zone manually'}
        </button>
        <button
          type="button"
          className="primary-action"
          disabled={
            !selected ||
            !tileReady ||
            !confirmedAddress.trim() ||
            (addressNeedsReview && !addressAcknowledged)
          }
          onClick={() => onConfirm(view.center, confirmedAddress.trim())}
        >
          Confirm location
        </button>
      </footer>
    </dialog>
  );
}
