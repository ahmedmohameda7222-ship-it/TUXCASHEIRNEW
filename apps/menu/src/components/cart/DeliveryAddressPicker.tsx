import { useEffect, useRef, useState } from 'react';
import { MapPin, Plus } from 'lucide-react';
import { useCustomerAccount } from '@/account/CustomerAccount';
import {
  draftStorageKey,
  readAddressDraft,
  newAddressDraftId,
  clearNewAddressDraftId,
} from '@/account/addressDraft';
import { SavedAddressForm } from '@/account/SavedAddressForm';
import type { SavedAddress, SavedAddressDraft } from '@/account/savedAddressContract';
export function DeliveryAddressPicker({
  userId,
  selected,
  onSelect,
  disabled = false,
}: {
  userId: string;
  selected: SavedAddress | null;
  onSelect(address: SavedAddress | null): void;
  disabled?: boolean;
}) {
  const account = useCustomerAccount();
  const [list, setList] = useState<{ userId: string; addresses: SavedAddress[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SavedAddress | null>(null);
  const [reload, setReload] = useState(0);
  const draftId = useRef<string | null>(null);
  const activeUser = useRef(userId);
  activeUser.current = userId;
  useEffect(() => {
    let active = true;
    setList(null);
    setError(null);
    void account
      .getSavedAddresses(userId)
      .then((addresses) => {
        if (active) setList({ userId, addresses });
      })
      .catch(() => {
        if (active) setError("We couldn't load your saved addresses. Try again.");
      });
    return () => {
      active = false;
    };
  }, [userId, account.getSavedAddresses, reload]);
  const addresses = list?.userId === userId ? list.addresses : null;
  useEffect(() => {
    if (
      addresses &&
      selected &&
      !addresses.some(
        (a) =>
          a.id === selected.id && a.revision === selected.revision && !!a.apartmentNumber?.trim(),
      )
    )
      onSelect(null);
  }, [addresses, selected, onSelect]);
  const save = async (draft: SavedAddressDraft, reconcile = false) => {
    if (disabled || activeUser.current !== userId || !draftId.current)
      throw Error('Sign in again before saving this address.');
    const saved = await account.saveAddress(
      userId,
      draftId.current,
      editing?.revision ?? 0,
      draft,
      reconcile,
    );
    if (activeUser.current !== userId) return;
    setList((previous) => ({
      userId,
      addresses: [
        ...(previous?.userId === userId ? previous.addresses : []).filter((a) => a.id !== saved.id),
        saved,
      ],
    }));
    onSelect(saved);
    if (!editing) clearNewAddressDraftId(userId);
    draftId.current = null;
    setEditing(null);
    setCreating(false);
  };
  return (
    <section aria-labelledby="checkout-address-title" className="v14-delivery-addresses">
      <h3 id="checkout-address-title">Saved addresses</h3>
      {!addresses && !error && (
        <p role="status" className="v14-cart-hint">
          Loading your addresses…
        </p>
      )}
      {error && (
        <div role="alert" className="v14-cart-alert">
          {error}
          <button
            type="button"
            className="v14-cart-text"
            disabled={disabled}
            onClick={() => setReload((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}
      {addresses?.length === 0 && (
        <p className="v14-cart-hint">
          Add an address to see if delivery is available at your location.
        </p>
      )}
      {addresses && (
        <div className="v14-delivery-address-list">
          {addresses.map((a) => (
            <button
              key={a.id}
              type="button"
              className="v14-delivery-address-card"
              aria-pressed={selected?.id === a.id && selected.revision === a.revision}
              disabled={disabled || creating}
              onClick={() => {
                if (a.apartmentNumber?.trim()) onSelect(a);
                else {
                  onSelect(null);
                  draftId.current = a.id;
                  setEditing(a);
                  setCreating(true);
                }
              }}
            >
              <MapPin size={20} aria-hidden="true" />
              <span>
                <strong>{a.address}</strong>
                <small>
                  Building {a.buildingNumber}
                  {a.apartmentNumber ? `, Apt ${a.apartmentNumber}` : ''}
                </small>
                {a.landmark && <small>{a.landmark}</small>}
                {!a.apartmentNumber?.trim() && (
                  <small>Apartment number required · Edit address</small>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
      {creating ? (
        <SavedAddressForm
          key={userId + ':' + (editing?.id ?? 'new')}
          embedded
          initial={editing ?? undefined}
          draftKey={draftStorageKey(userId, editing?.id ?? 'new', editing?.revision ?? 0)}
          onSave={save}
          onReloadAfterConflict={async () => {
            const addresses = await account.getSavedAddresses(userId);
            if (activeUser.current !== userId) throw Error('The selected account changed.');
            setList({ userId, addresses });
            onSelect(null);
            if (!editing) clearNewAddressDraftId(userId);
            draftId.current = null;
            setEditing(null);
            setCreating(false);
          }}
          onCancel={() => {
            setCreating(false);
            if (!editing) clearNewAddressDraftId(userId);
            setEditing(null);
            draftId.current = null;
            setReload((n) => n + 1);
          }}
          submitLabel="Save and use address"
        />
      ) : (
        addresses !== null && (
          <button
            type="button"
            className="v14-cart-outline v14-delivery-create-address"
            disabled={disabled}
            onClick={() => {
              // A new unsaved destination must never reuse the previous
              // address or its quote. Explicitly reselect on cancel, or save to
              // request a quote for the new destination.
              onSelect(null);
              draftId.current = newAddressDraftId(userId);
              setEditing(null);
              setCreating(true);
            }}
          >
            <Plus size={18} aria-hidden="true" />
            {readAddressDraft(draftStorageKey(userId, 'new', 0))
              ? 'Resume address'
              : 'Create new address'}
          </button>
        )
      )}
    </section>
  );
}
