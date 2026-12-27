import { useEffect, useState, type FormEvent } from 'react';
import { Phone } from 'lucide-react';
import type { AdminSupplier, DirectPurchase } from '@tux/admin-contracts';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { purchaseMoney } from './directPurchasePresentation';

type ContactInput = {
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
};
export function PurchaseContacts({
  suppliers,
  purchases,
  supplierBalances,
  owner,
  truncated,
  pending,
  error,
  onSave,
  onDelete,
  onViewPurchases,
  onResetError,
  onDirty,
}: {
  suppliers: readonly AdminSupplier[];
  purchases: readonly DirectPurchase[];
  supplierBalances?: readonly { supplierId: string; outstandingMinor: number }[];
  owner: boolean;
  truncated?: boolean;
  pending: boolean;
  error: string | null;
  onSave: (existing: AdminSupplier | null, input: ContactInput, done: () => void) => void;
  onDelete: (existing: AdminSupplier, done: () => void) => void;
  onViewPurchases: (id: string) => void;
  onResetError: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(''),
    [contactName, setContactName] = useState(''),
    [phone, setPhone] = useState('');
  const [search, setSearch] = useState('');
  const selected = suppliers.find((s) => s.id === selectedId) ?? null;
  const dirty =
    editing &&
    (name !== (selected?.name ?? '') ||
      contactName !== (selected?.contactName ?? '') ||
      phone !== (selected?.phone ?? ''));
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  const canLeave = () => !pending && (!dirty || window.confirm('Discard unsaved contact changes?'));
  const contacts = suppliers.filter(
    (s) =>
      s.active &&
      [s.name, s.contactName, s.phone].some((v) =>
        v?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  const due = (id: string) =>
    supplierBalances
      ? (supplierBalances.find((b) => b.supplierId === id)?.outstandingMinor ?? 0)
      : purchases.reduce(
          (sum, p) =>
            sum + (p.supplierId === id && p.status === 'RECORDED' ? (p.outstandingMinor ?? 0) : 0),
          0,
        );
  const start = (contact: AdminSupplier | null) => {
    if (!canLeave()) return;
    onResetError();
    setSelectedId(contact?.id ?? null);
    setName(contact?.name ?? '');
    setContactName(contact?.contactName ?? '');
    setPhone(contact?.phone ?? '');
    setEditing(true);
  };
  const close = () => {
    if (!canLeave()) return;
    setEditing(false);
    setSelectedId(null);
  };
  function save(e: FormEvent) {
    e.preventDefault();
    if (!pending && name.trim())
      onSave(
        selected,
        {
          name: name.trim(),
          contactName: contactName.trim() || null,
          phone: phone.trim() || null,
          email: selected?.email ?? null,
        },
        () => setEditing(false),
      );
  }
  return (
    <ResponsiveMasterDetail
      listLabel="Contacts"
      detailLabel="Contact details"
      detailActive={editing || !!selected}
      backHref="/purchasing"
      onClosePanel={close}
      list={
        <section className="direct-contact-list">
          <div className="direct-list-toolbar">
            <label className="admin-field">
              <span>Search contacts</span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                placeholder="Name, shop or phone"
              />
            </label>
            {owner && !editing && (
              <button className="admin-primary-button" type="button" onClick={() => start(null)}>
                Add contact
              </button>
            )}
          </div>
          <div className="direct-history-list">
            {contacts.map((contact) => (
              <button
                type="button"
                key={contact.id}
                className={`direct-history-row direct-item-action ${contact.id === selectedId ? 'is-selected' : ''}`}
                onClick={() => {
                  if (!canLeave()) return;
                  onResetError();
                  setEditing(false);
                  setSelectedId(contact.id);
                }}
              >
                <div>
                  <strong>{contact.name}</strong>
                  <small>
                    {contact.contactName ?? 'Contact'} · {contact.phone ?? 'No phone'}
                  </small>
                </div>
                <div>
                  <strong>{purchaseMoney(due(contact.id))}</strong>
                  <small>
                    {truncated && !supplierBalances
                      ? 'Recent known outstanding'
                      : 'Known outstanding'}
                  </small>
                </div>
              </button>
            ))}
          </div>
          {contacts.length === 0 && <p className="direct-muted">No matching contacts.</p>}
        </section>
      }
      detail={
        editing ? (
          <section className="direct-purchase-detail">
            <h2>{selected ? 'Edit contact' : 'Add contact'}</h2>
            <form className="direct-purchase-form" onSubmit={save}>
              <label className="admin-field">
                Shop name
                <input
                  required
                  maxLength={160}
                  value={name}
                  disabled={pending}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </label>
              <label className="admin-field">
                Contact name
                <input
                  maxLength={160}
                  value={contactName}
                  disabled={pending}
                  onChange={(e) => setContactName(e.currentTarget.value)}
                />
              </label>
              <label className="admin-field">
                Phone
                <input
                  type="tel"
                  maxLength={60}
                  value={phone}
                  disabled={pending}
                  onChange={(e) => setPhone(e.currentTarget.value)}
                />
              </label>
              {error && (
                <p role="alert" className="admin-inline-error">
                  {error}
                </p>
              )}
              <div className="direct-form-footer">
                <button
                  className="admin-secondary-button"
                  type="button"
                  disabled={pending}
                  onClick={close}
                >
                  Cancel
                </button>
                <button type="submit" className="admin-primary-button" disabled={pending}>
                  {pending ? 'Saving…' : 'Save contact'}
                </button>
              </div>
            </form>
          </section>
        ) : selected ? (
          <section className="direct-purchase-detail">
            <h2>{selected.name}</h2>
            <dl className="direct-detail-facts">
              <div>
                <dt>Contact</dt>
                <dd>{selected.contactName ?? '—'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{selected.phone ?? '—'}</dd>
              </div>
            </dl>
            {selected.phone && (
              <a
                className="admin-secondary-button direct-phone"
                href={'tel:' + selected.phone.replace(/[^+\d]/g, '')}
              >
                <Phone size={16} /> Call
              </a>
            )}
            <div className="direct-purchase-total">
              <span>
                {truncated && !supplierBalances
                  ? 'Recent known outstanding balance'
                  : 'Known outstanding balance'}
              </span>
              <strong>{purchaseMoney(due(selected.id))}</strong>
              {purchases.some(
                (p) =>
                  p.supplierId === selected.id &&
                  p.status === 'RECORDED' &&
                  p.outstandingMinor === null,
              ) ? (
                <small className="direct-muted">
                  Some historical purchase payments are unknown and not included in this balance.
                </small>
              ) : null}
            </div>
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => onViewPurchases(selected.id)}
            >
              View purchases
            </button>
            {owner && (
              <div className="direct-detail-actions">
                <button
                  type="button"
                  className="admin-secondary-button"
                  onClick={() => start(selected)}
                >
                  Edit contact
                </button>
                <button
                  type="button"
                  className="admin-secondary-button direct-destructive-text"
                  disabled={pending || due(selected.id) > 0}
                  onClick={() => {
                    onResetError();
                    setDeleting(true);
                  }}
                >
                  Delete contact
                </button>
              </div>
            )}
            {error && (
              <p role="alert" className="admin-inline-error">
                {error}
              </p>
            )}
            {deleting && (
              <AdminDialog
                open
                variant="sheet"
                title="Delete contact?"
                description="The contact will be removed from new purchases. Existing purchase records keep their historical supplier details."
                onOpenChange={(open) => {
                  if (!open && !pending) setDeleting(false);
                }}
                footer={
                  <>
                    <button
                      className="admin-secondary-button"
                      type="button"
                      disabled={pending}
                      onClick={() => setDeleting(false)}
                    >
                      Keep contact
                    </button>
                    <button
                      type="button"
                      className="admin-destructive-button"
                      disabled={pending}
                      onClick={() =>
                        onDelete(selected, () => {
                          setDeleting(false);
                          setSelectedId(null);
                        })
                      }
                    >
                      Delete contact
                    </button>
                  </>
                }
              >
                {error && (
                  <p role="alert" className="admin-inline-error">
                    {error}
                  </p>
                )}
              </AdminDialog>
            )}
          </section>
        ) : null
      }
    />
  );
}
