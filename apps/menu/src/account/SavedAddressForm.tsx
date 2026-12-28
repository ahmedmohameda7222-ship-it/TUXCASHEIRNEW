import { useState, type FormEvent } from 'react';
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
        const { latitude, longitude } = coords;
        update({ latitude, longitude });
        setNotice('Delivery location detected. Check your street and building details.');
        const endpoint = import.meta.env.VITE_MENU_REVERSE_GEOCODE_URL;
        try {
          if (endpoint) {
            const url = new URL(endpoint, window.location.origin);
            if (url.protocol === 'https:' || url.origin === window.location.origin) {
              url.searchParams.set('lat', String(latitude));
              url.searchParams.set('lon', String(longitude));
              const response = await fetch(url, {
                credentials: 'omit',
                cache: 'no-store',
                signal: AbortSignal.timeout(7000),
              });
              if (response.ok) {
                const data = await response.json();
                const address = data?.features?.[0]?.properties?.formatted;
                if (typeof address === 'string')
                  setDraft((old) => ({
                    ...old,
                    address: old.address.trim() ? old.address : address.slice(0, 300),
                  }));
              }
            }
          }
        } catch {
          /* Coordinates remain useful when geocoder is unavailable. */
        } finally {
          setLocating(false);
        }
      },
      () => {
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
      <button
        type="button"
        className="tux-account-outline"
        disabled={locating || busy}
        onClick={detect}
      >
        {locating ? 'Detecting location…' : 'Detect my location'}
      </button>
      <SavedAddressMap
        latitude={draft.latitude}
        longitude={draft.longitude}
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
