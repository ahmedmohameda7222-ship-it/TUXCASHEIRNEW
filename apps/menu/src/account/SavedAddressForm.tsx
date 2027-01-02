import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  AddressConflictError,
  AddressSaveUncertainError,
  validateSavedAddress,
  type SavedAddressDraft,
} from './savedAddressContract';
import './account.css';
import { CheckCircle2 } from 'lucide-react';
import {
  EGYPT_REVERSE_STREET_LIMIT,
  selectEgyptReverseArea,
  selectEgyptReverseStreet,
} from '@tux/domain';
import { readAddressDraft, writeAddressDraft, clearAddressDraft } from './addressDraft';
import { SavedAddressMap } from './SavedAddressMap';
type EditableDraft = SavedAddressDraft & {
  confirmed?: boolean;
  manualStreet?: boolean;
  mapOpen?: boolean;
  uncertainSave?: boolean;
};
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
  onReloadAfterConflict,
  submitLabel = 'Save address',
  embedded = false,
  draftKey,
}: {
  initial?: SavedAddressDraft;
  onSave(draft: SavedAddressDraft, reconcile?: boolean): Promise<void>;
  onCancel(): void;
  onReloadAfterConflict(): Promise<void>;
  submitLabel?: string;
  embedded?: boolean;
  draftKey: string;
}) {
  const locationDescription = useId();
  const geoapifyKey = (import.meta.env.VITE_MENU_GEOAPIFY_API_KEY as string | undefined)?.trim();
  const active = useRef(true);
  const lookup = useRef<AbortController | null>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const scrollToSelection = useRef(false);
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
  const [conflict, setConflict] = useState(false);
  const [draft, setDraft] = useState<EditableDraft>(() => {
    const restored = readAddressDraft(draftKey) as EditableDraft | null;
    const value = restored ?? initial ?? blank;
    const hasLocation = value.latitude !== null && value.longitude !== null;
    const confirmed = (restored?.confirmed ?? hasLocation) && hasLocation;
    return { ...value, confirmed, mapOpen: restored?.mapOpen ?? !confirmed };
  });
  const draftRef = useRef(draft);
  useEffect(() => {
    if (!draft.mapOpen && scrollToSelection.current) {
      scrollToSelection.current = false;
      selectedRef.current?.scrollIntoView({ block: 'nearest' });
      selectedRef.current?.focus({ preventScroll: true });
    }
  }, [draft.mapOpen]);
  const manual = useRef(draft.manualStreet ?? !!draft.address);
  const debounce = useRef<number | null>(null);
  const generation = useRef(0);
  const saveInFlight = useRef(false);
  const [busy, setBusy] = useState(false),
    [locating, setLocating] = useState(false),
    [error, setError] = useState(
      draft.uncertainSave ? new AddressSaveUncertainError().message : '',
    ),
    [notice, setNotice] = useState('');
  const update = (patch: Partial<EditableDraft>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    writeAddressDraft(draftKey, next);
  };
  useEffect(
    () => () => {
      if (debounce.current !== null) window.clearTimeout(debounce.current);
    },
    [],
  );
  const cancelLookup = () => {
    lookup.current?.abort();
    if (debounce.current !== null) window.clearTimeout(debounce.current);
    generation.current++;
  };
  const reverse = (latitude: number, longitude: number) => {
    cancelLookup();
    const request = generation.current;
    if (cooldown) return;
    debounce.current = window.setTimeout(async () => {
      const current = () => active.current && request === generation.current;
      const endpoint = geoapifyKey
        ? 'https://api.geoapify.com/v1/geocode/reverse'
        : import.meta.env.VITE_MENU_REVERSE_GEOCODE_URL;
      if (!endpoint) return;
      const controller = new AbortController();
      lookup.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), 7000);
      try {
        const url = new URL(endpoint, window.location.origin);
        if (url.protocol !== 'https:' && url.origin !== window.location.origin) return;
        url.searchParams.set('lat', String(latitude));
        url.searchParams.set('lon', String(longitude));
        const directGeoapify = Boolean(geoapifyKey) || url.hostname === 'api.geoapify.com';
        if (directGeoapify) {
          url.searchParams.set('type', 'street');
          url.searchParams.set('lang', 'en');
          url.searchParams.set('limit', EGYPT_REVERSE_STREET_LIMIT);
          if (geoapifyKey) url.searchParams.set('apiKey', geoapifyKey);
        }
        const response = await fetch(url, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: directGeoapify ? 'origin' : 'no-referrer',
          signal: controller.signal,
        });
        if (!current()) return;
        if (!response.ok) {
          if (response.status === 429) {
            setCooldown(true);
            const retry = response.headers.get('Retry-After');
            const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 30;
            cooldownTimer.current = window.setTimeout(
              () => setCooldown(false),
              Math.min(300, Math.max(30, seconds)) * 1000,
            );
          }
          throw Error('Address lookup unavailable.');
        }
        const data = await response.json();
        if (!current()) return;
        const street = selectEgyptReverseStreet(data);
        if (!street) {
          const area = selectEgyptReverseArea(data);
          if (area) {
            setNotice(
              'Nearby mapped area only (approximate): ' +
                area.label +
                '. Enter or check your exact street manually.',
            );
            return;
          }
        }
        // The separately configured legacy reverse provider returns a formatted-only
        // feature, not the Geoapify confidence contract. Keep that existing approximate
        // suggestion without ever falling back to an unqualified Geoapify feature.
        const properties = data?.features?.[0]?.properties;
        const legacyLabel =
          !directGeoapify &&
          typeof properties?.formatted === 'string' &&
          !['result_type', 'distance', 'rank', 'country_code', 'street'].some((key) =>
            Object.prototype.hasOwnProperty.call(properties, key),
          )
            ? properties.formatted.trim()
            : '';
        const label = street?.label ?? legacyLabel;
        if (!label) throw Error('Address lookup unavailable.');
        if (!manual.current && !draftRef.current.address.trim()) {
          update({ address: label.slice(0, 300), manualStreet: false });
          setNotice(
            'Nearby mapped ' +
              (street ? 'street' : 'address') +
              ' (approximate). Check your street and building details.',
          );
        }
      } catch {
        if (current())
          setNotice('No reliable nearby street was found. Enter or check your address manually.');
      } finally {
        window.clearTimeout(timeout);
      }
    }, 450);
  };
  const detect = () => {
    if (!navigator.geolocation) {
      setError('Location detection is not supported on this device.');
      return;
    }
    setLocating(true);
    setError('');
    setNotice('');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!active.current) return;
        const { latitude, longitude } = coords;
        update({
          latitude,
          longitude,
          confirmed: true,
          ...(manual.current ? {} : { address: '' }),
        });
        setNotice('Delivery location detected. Check the pin and your address details.');
        setLocating(false);
        reverse(latitude, longitude);
      },
      () => {
        if (!active.current) return;
        setLocating(false);
        setError(
          'Could not detect your location. Allow location access or select a location on the map.',
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  };
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saveInFlight.current || locating || conflict) return;
    saveInFlight.current = true;
    setBusy(true);
    setError('');
    const wasUncertain = Boolean(draftRef.current.uncertainSave);
    try {
      const latest = draftRef.current;
      // A pre-upgrade uncertain draft may omit the newly required apartment.
      // Do not replay a now-invalid payload or unlock it for a silent rewrite.
      if (wasUncertain && !latest.apartmentNumber?.trim()) {
        setConflict(true);
        setError('This address now needs an apartment number. Reload your saved addresses first.');
        return;
      }
      if (latest.confirmed === false && latest.latitude !== null && latest.longitude !== null)
        throw Error('Confirm your location on the map first.');
      const valid = validateSavedAddress(latest);
      cancelLookup();
      // Persist the exact submitted draft before any asynchronous work. A reload
      // or interrupted response must reconcile this operation, not mint a new id.
      update({ uncertainSave: true });
      await onSave(valid, wasUncertain);
      clearAddressDraft(draftKey);
    } catch (e) {
      if (active.current) {
        if (e instanceof AddressConflictError) {
          setConflict(true);
          update({ uncertainSave: false });
        } else {
          update({ uncertainSave: wasUncertain || e instanceof AddressSaveUncertainError });
        }
        setError(e instanceof Error ? e.message : 'Could not save your address.');
      }
    } finally {
      saveInFlight.current = false;
      setBusy(false);
    }
  };
  const reloadAfterConflict = async () => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setBusy(true);
    cancelLookup();
    try {
      await onReloadAfterConflict();
      // Keep local edits if the fresh list cannot be loaded.
      clearAddressDraft(draftKey);
    } catch {
      setError('Could not reload your saved addresses. Your unsaved edits are still here.');
    } finally {
      saveInFlight.current = false;
      setBusy(false);
    }
  };
  const fields = (
    <>
      {!draft.mapOpen && draft.confirmed && (
        <div className="tux-address-selected" ref={selectedRef} tabIndex={-1}>
          <div className="tux-address-selected-heading" role="status">
            <CheckCircle2 size={20} aria-hidden="true" />
            <strong>{draft.address.trim() ? 'Address confirmed' : 'Location selected'}</strong>
          </div>
          <p>Enter your building details and save your address.</p>
          <button
            type="button"
            className="tux-account-outline"
            disabled={busy || locating || draft.uncertainSave}
            onClick={() => {
              cancelLookup();
              update({ mapOpen: true, confirmed: false });
              setNotice('');
              setError('');
            }}
          >
            Change location
          </button>
        </div>
      )}
      <label>
        <span>
          Address{' '}
          <span className="tux-address-required-mark" aria-hidden="true">
            *
          </span>
        </span>
        <input
          aria-label="Address"
          autoComplete="street-address"
          disabled={busy || draft.uncertainSave}
          required
          maxLength={300}
          value={draft.address}
          onChange={(e) => {
            manual.current = !!e.target.value.trim();
            update({ address: e.target.value, manualStreet: manual.current });
          }}
        />
      </label>
      {draft.mapOpen && geoapifyKey && (
        <>
          <span id={locationDescription} className="sr-only">
            Coordinates are sent to Geoapify to suggest your address.
          </span>
          <p className="tux-account-caption">
            <a href="/privacy" target="_blank" rel="noopener noreferrer">
              Privacy policy
            </a>
          </p>
        </>
      )}
      {draft.mapOpen && (
        <>
          <button
            type="button"
            className="tux-account-outline"
            disabled={locating || busy || cooldown || draft.uncertainSave}
            aria-describedby={geoapifyKey ? locationDescription : undefined}
            title={geoapifyKey ? 'Use your location to suggest an address' : undefined}
            onClick={detect}
          >
            {locating
              ? 'Detecting location…'
              : cooldown
                ? 'Try location again shortly'
                : 'Detect my location'}
          </button>
          <SavedAddressMap
            latitude={draft.latitude}
            longitude={draft.longitude}
            disabled={locating || busy || draft.uncertainSave}
            onPreview={(latitude, longitude) => {
              update({
                latitude,
                longitude,
                confirmed: false,
                ...(manual.current ? {} : { address: '' }),
              });
              setNotice('');
              reverse(latitude, longitude);
            }}
            onSelect={(latitude, longitude) => {
              scrollToSelection.current = true;
              const moved =
                latitude !== draftRef.current.latitude || longitude !== draftRef.current.longitude;
              update({
                latitude,
                longitude,
                confirmed: true,
                mapOpen: false,
                ...(!manual.current && moved ? { address: '' } : {}),
              });
              setError('');
              setNotice(
                !manual.current && draftRef.current.address.trim()
                  ? `Nearby mapped ${geoapifyKey ? 'street' : 'address'} (approximate). Check your street and building details.`
                  : '',
              );
              // The confirmed coordinates are authoritative. Abort any older
              // lookup; only a current lookup may populate an empty street.
              cancelLookup();
              if (!manual.current && !draftRef.current.address.trim()) reverse(latitude, longitude);
            }}
          />
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      <label>
        <span>
          Building number{' '}
          <span className="tux-address-required-mark" aria-hidden="true">
            *
          </span>
        </span>
        <input
          aria-label="Building number"
          required
          disabled={busy || draft.uncertainSave}
          maxLength={50}
          value={draft.buildingNumber}
          onChange={(e) => update({ buildingNumber: e.target.value })}
        />
      </label>
      <label>
        <span>
          Apartment number{' '}
          <span className="tux-address-required-mark" aria-hidden="true">
            *
          </span>
        </span>
        <input
          aria-label="Apartment number"
          required
          maxLength={50}
          disabled={busy || draft.uncertainSave}
          value={draft.apartmentNumber ?? ''}
          onChange={(e) => update({ apartmentNumber: e.target.value })}
        />
      </label>
      <label>
        Landmark or special directions (optional)
        <input
          maxLength={300}
          disabled={busy || draft.uncertainSave}
          value={draft.landmark ?? ''}
          onChange={(e) => update({ landmark: e.target.value })}
        />
      </label>
      {error && (
        <p role="alert" className="tux-account-alert">
          {error}
        </p>
      )}
      {conflict && (
        <>
          <p>Reload to see your latest saved addresses. Unsaved changes will be lost.</p>
          <button
            type="button"
            className="tux-account-outline"
            disabled={busy}
            onClick={() => void reloadAfterConflict()}
          >
            Reload saved addresses
          </button>
        </>
      )}
      <button
        type={embedded ? 'button' : 'submit'}
        onClick={embedded ? () => void save() : undefined}
        className="tux-account-primary"
        disabled={busy || locating || conflict}
      >
        {busy ? 'Saving…' : draft.uncertainSave ? 'Retry save' : submitLabel}
      </button>
      <button
        type="button"
        className="tux-account-outline"
        disabled={busy || draft.uncertainSave}
        onClick={() => {
          clearAddressDraft(draftKey);
          onCancel();
        }}
      >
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
