import { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { useCustomerAccount } from './CustomerAccount';
import {
  draftStorageKey,
  readAddressDraft,
  newAddressDraftId,
  clearNewAddressDraftId,
} from './addressDraft';
import { SavedAddressForm } from './SavedAddressForm';
import type { SavedAddress, SavedAddressDraft } from './savedAddressContract';
export function SavedAddresses({ subject }: { subject: string }) {
  const account = useCustomerAccount();
  const [addresses, setAddresses] = useState<SavedAddress[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [revision, setRevision] = useState(0),
    [editor, setEditor] = useState<{ id: string; initial?: SavedAddress } | null>(null),
    [removing, setRemoving] = useState<string | null>(null),
    [confirm, setConfirm] = useState<string | null>(null);
  const generation = useRef(0);
  const hasSnapshot = useRef(false);
  useEffect(() => {
    let active = true;
    const request = ++generation.current;
    const isCurrent = () => active && generation.current === request;
    // Keep the last confirmed snapshot displayed while revalidating it.
    setLoading(!hasSnapshot.current);
    setError('');
    void account
      .getSavedAddresses(subject)
      .then((rows) => {
        if (isCurrent()) {
          hasSnapshot.current = true;
          setAddresses(rows);
        }
      })
      .catch((e) => {
        if (isCurrent()) setError(e.message);
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [subject, revision, account.getSavedAddresses]);
  const save = async (draft: SavedAddressDraft, reconcile = false) => {
    if (!editor) return;
    const saved = await account.saveAddress(
      subject,
      editor.id,
      editor.initial?.revision ?? 0,
      draft,
      reconcile,
    );
    // Invalidate any read started before the authoritative mutation resolved.
    generation.current++;
    setAddresses((rows) => [saved, ...rows.filter((row) => row.id !== saved.id)]);
    if (!editor.initial) clearNewAddressDraftId(subject);
    setEditor(null);
    setRevision((n) => n + 1);
  };
  const remove = async (row: SavedAddress) => {
    setRemoving(row.id);
    setError('');
    try {
      await account.removeAddress(subject, row.id, row.revision);
      generation.current++;
      setAddresses((rows) => rows.filter((r) => r.id !== row.id));
      setConfirm(null);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove your address.');
    } finally {
      setRemoving(null);
    }
  };
  return (
    <section className="tux-account-card">
      <div className="tux-account-card-head">
        <h2>Saved addresses</h2>
        {!editor && addresses.length < 20 && (
          <button type="button" onClick={() => setEditor({ id: newAddressDraftId(subject) })}>
            {readAddressDraft(draftStorageKey(subject, 'new', 0))
              ? 'Resume address'
              : 'Create new address'}
          </button>
        )}
      </div>
      {loading && <p role="status">Loading saved addresses…</p>}
      {error && (
        <>
          <p role="alert" className="tux-account-alert">
            {error}
          </p>
          <button
            className="tux-account-outline"
            type="button"
            onClick={() => setRevision((n) => n + 1)}
          >
            Refresh addresses
          </button>
        </>
      )}
      {!loading && !error && !addresses.length && !editor && (
        <p>No saved addresses yet. Add one for delivery.</p>
      )}
      {addresses.map((row) => (
        <article className="tux-account-order" key={row.id}>
          <h3>{row.address}</h3>
          <p>
            Building {row.buildingNumber}
            {row.apartmentNumber ? ', apartment ' + row.apartmentNumber : ''}
          </p>
          {row.landmark && <p>{row.landmark}</p>}
          <div className="tux-account-actions">
            <button
              type="button"
              className="tux-account-small-action"
              disabled={!!editor || !!removing}
              onClick={() => setEditor({ id: row.id, initial: row })}
            >
              <Pencil size={15} aria-hidden="true" /> Edit address
            </button>
            <button
              type="button"
              className="tux-account-danger-action"
              disabled={!!editor || !!removing}
              onClick={() => setConfirm(row.id)}
            >
              <Trash2 size={15} aria-hidden="true" /> Remove address
            </button>
          </div>
          {confirm === row.id && (
            <div className="tux-account-actions tux-account-remove-confirm">
              <p>Remove this saved address?</p>
              <button
                className="tux-account-confirm-remove"
                type="button"
                disabled={!!removing}
                onClick={() => void remove(row)}
              >
                Remove
              </button>
              <button
                className="tux-account-small-action"
                type="button"
                disabled={!!removing}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
            </div>
          )}
        </article>
      ))}
      {editor && (
        <SavedAddressForm
          key={subject + ':' + editor.id}
          draftKey={draftStorageKey(
            subject,
            editor.initial?.id ?? 'new',
            editor.initial?.revision ?? 0,
          )}
          initial={editor.initial}
          onSave={save}
          onReloadAfterConflict={async () => {
            const rows = await account.getSavedAddresses(subject);
            generation.current++;
            hasSnapshot.current = true;
            setAddresses(rows);
            setLoading(false);
            setError('');
            if (!editor.initial) clearNewAddressDraftId(subject);
            setEditor(null);
          }}
          onCancel={() => {
            if (!editor.initial) clearNewAddressDraftId(subject);
            setEditor(null);
          }}
        />
      )}
    </section>
  );
}
