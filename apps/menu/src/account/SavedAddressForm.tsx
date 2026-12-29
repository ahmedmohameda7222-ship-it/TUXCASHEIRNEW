import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { validateSavedAddress, type SavedAddressDraft } from './savedAddressContract';
import './account.css';
import { SavedAddressMap } from './SavedAddressMap';
const blank: SavedAddressDraft = {
  address: '',
  buildingNumber: '',
  apartmentNumber: '',
  landmark: '',
  latitude: null,
  longitude: null,
};
export function SavedAddressForm({
  initial,
  onSave,
  onCancel,
  submitLabel = 'Save address',
  embedded = false,
}: {
  initial?: SavedAddressDraft;
  onSave(draft: SavedAddressDraft): Promise<void>;
  onCancel(): void;
  submitLabel?: string;
  embedded?: boolean;
}) {
  const locationDescription = useId();
  const geoapifyKey = (import.meta.env.VITE_MENU_GEOAPIFY_API_KEY as string | undefined)?.trim();
  const active = useRef(true);
  const lookup = useRef<AbortController | null>(null);
  const cooldownTimer = useRef<number | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      lookup.current?.abort();
      if (cooldownTimer.current !== null) window.clearTimeout(cooldownTimer.current);
    };
  }, []);
  const [cooldown, setCooldown] = useState(false);
  const [draft, setDraft] = useState<SavedAddressDraft>(initial ?? blank);
  const [busy, setBusy] = useState(false),
    [locating, setLocating] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const update = (patch: Partial<SavedAddressDraft>) => setDraft((old) => ({ ...old, ...patch }));
  const detect = () => {
    if (!navigator.geolocation) {
      setError('Location detection is not supported on this device.');
      return;
    }
    setLocating(true);
    setError('');
    setNotice('');
    navigator.geolocation.getCurrentPosition(
      async ({ coords }) => {
        if (!active.current) return;
        const { latitude, longitude } = coords;
        update({ latitude, longitude });
        setNotice('Delivery location detected. Check your street and building details.');
        const endpoint = geoapifyKey
          ? 'https://api.geoapify.com/v1/geocode/reverse'
          : import.meta.env.VITE_MENU_REVERSE_GEOCODE_URL;
        const controller = new AbortController();
        lookup.current = controller;
        const timeout = window.setTimeout(() => controller.abort(), 7000);
        const unavailable = () => {
          if (active.current)
            setNotice(
              'Delivery location detected. Address lookup unavailable. Enter or check your address manually.',
            );
        };
        try {
          if (endpoint) {
            const url = new URL(endpoint, window.location.origin);
            if (url.protocol !== 'https:' && url.origin !== window.location.origin) {
              unavailable();
              return;
            }
            url.searchParams.set('lat', String(latitude));
            url.searchParams.set('lon', String(longitude));
            if (geoapifyKey) {
              url.searchParams.set('limit', '1');
              url.searchParams.set('apiKey', geoapifyKey);
            }
            const response = await fetch(url, {
              credentials: 'omit',
              cache: 'no-store',
              redirect: 'error',
              referrerPolicy: geoapifyKey ? 'origin' : 'no-referrer',
              signal: controller.signal,
            });
            if (!response.ok) {
              if (response.status === 429 && active.current) {
                // A manual retry must wait; don't schedule background provider requests.
                const retryAfter = response.headers.get('Retry-After');
                const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 30;
                setCooldown(true);
                if (cooldownTimer.current !== null) window.clearTimeout(cooldownTimer.current);
                cooldownTimer.current = window.setTimeout(
                  () => setCooldown(false),
                  Math.min(300, Math.max(30, seconds)) * 1000,
                );
              }
              unavailable();
              return;
            }
            const data = await response.json();
            const address = data?.features?.[0]?.properties?.formatted;
            if (typeof address === 'string' && address.trim()) {
              if (active.current)
                setDraft((old) => ({
                  ...old,
                  address: old.address.trim() ? old.address : address.trim().slice(0, 300),
                }));
            } else unavailable();
          }
        } catch {
          // No automatic retries. GPS coordinates remain available for manual address entry.
          unavailable();
        } finally {
          window.clearTimeout(timeout);
          if (lookup.current === controller) lookup.current = null;
          if (active.current) setLocating(false);
        }
      },
      () => {
        if (!active.current) return;
        setLocating(false);
        setError('Could not detect your location. Allow location access and try again.');
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  };
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || locating) return;
    setBusy(true);
    setError('');
    try {
      await onSave(validateSavedAddress(draft));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your address.');
    } finally {
      setBusy(false);
    }
  };
  const fields = (
    <>
      <label>
        Address
        <input
          autoComplete="street-address"
          required
          maxLength={300}
          value={draft.address}
          onChange={(e) => update({ address: e.target.value })}
        />
      </label>
      {geoapifyKey && (
        <>
          <span id={locationDescription} className="sr-only">
            Coordinates are sent to Geoapify to suggest your address.
          </span>
          <p className="tux-account-caption">
            <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">
              Powered by Geoapify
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
            <a href="/privacy" target="_blank" rel="noopener noreferrer">
              Privacy policy
            </a>
          </p>
        </>
      )}
      <button
        type="button"
        className="tux-account-outline"
        disabled={locating || busy || cooldown}
        aria-describedby={geoapifyKey ? locationDescription : undefined}
        title={geoapifyKey ? 'Use your location to suggest an address' : undefined}
        onClick={detect}
      >
        {locating
          ? 'Detecting location…'
          : cooldown
            ? 'Location lookup cooling down'
            : 'Detect my location'}
      </button>
      <SavedAddressMap
        latitude={draft.latitude}
        longitude={draft.longitude}
        disabled={locating || busy}
        onSelect={(latitude, longitude) => {
          update({ latitude, longitude });
          setNotice('Delivery location selected. Check your street and building details.');
        }}
      />
      {notice && <p role="status">{notice}</p>}
      {draft.latitude !== null && draft.longitude !== null && !notice && (
        <p>Delivery location saved.</p>
      )}
      <label>
        Building number
        <input
          required
          maxLength={50}
          value={draft.buildingNumber}
          onChange={(e) => update({ buildingNumber: e.target.value })}
        />
      </label>
      <label>
        Apartment number (optional)
        <input
          maxLength={50}
          value={draft.apartmentNumber ?? ''}
          onChange={(e) => update({ apartmentNumber: e.target.value })}
        />
      </label>
      <label>
        Landmark or special directions (optional)
        <input
          maxLength={300}
          value={draft.landmark ?? ''}
          onChange={(e) => update({ landmark: e.target.value })}
        />
      </label>
      {error && (
        <p role="alert" className="tux-account-alert">
          {error}
        </p>
      )}
      <button
        type={embedded ? 'button' : 'submit'}
        onClick={embedded ? () => void save() : undefined}
        className="tux-account-primary"
        disabled={busy || locating}
      >
        {busy ? 'Saving…' : submitLabel}
      </button>
      <button type="button" className="tux-account-outline" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </>
  );
  return embedded ? (
    <div className="tux-account-form tux-saved-address-form">{fields}</div>
  ) : (
    <form className="tux-account-form tux-saved-address-form" onSubmit={(e) => void save(e)}>
      {fields}
    </form>
  );
}
