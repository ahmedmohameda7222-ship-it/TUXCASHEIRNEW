import { Check, Search } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { AdminDialog } from '../components/overlay/AdminDialog';

type Choice = { id: string; label: string; searchText?: string };
/** One touch target opens a searchable choice sheet; filtering and cancelling never alter the draft. */
export function PurchaseChoice({
  label,
  name,
  placeholder,
  options,
  value,
  disabled,
  onChange,
}: {
  label: ReactNode;
  name: string;
  placeholder: string;
  options: readonly Choice[];
  value: string;
  disabled: boolean;
  onChange(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const normalize = (text: string) => text.trim().toLocaleLowerCase();
  const matching = options.filter((option) =>
    normalize(`${option.label} ${option.searchText ?? ''}`).includes(normalize(query)),
  );
  const selected = options.find((option) => option.id === value);
  const selectedLabel = selected?.label ?? (value ? 'Selection unavailable' : placeholder);
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const choose = (next: string) => {
    if (next !== value) onChange(next);
    close();
  };
  return (
    <div className="admin-field direct-purchase-choice">
      <label htmlFor={id}>{label}</label>
      <button
        id={id}
        type="button"
        className="direct-choice-trigger"
        aria-label={name}
        aria-describedby={`${id}-value`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        <span id={`${id}-value`}>{selectedLabel}</span>
        <Search size={18} aria-hidden="true" />
      </button>
      {open ? (
        <AdminDialog
          open
          variant="sheet"
          mobilePresentation="fullscreen"
          title={`Choose ${name.toLowerCase()}`}
          initialFocusRef={inputRef}
          onOpenChange={(next) => {
            if (!next) close();
          }}
          footer={
            <button className="admin-secondary-button" type="button" onClick={close}>
              Cancel
            </button>
          }
        >
          <label className="admin-field direct-choice-search">
            <span>Search choices</span>
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Search by name"
              aria-label={`Find ${name.toLowerCase()} choices`}
            />
          </label>
          {matching.length === 0 ? (
            <p className="direct-muted" role="status">
              No matching choices. The current selection is unchanged.
            </p>
          ) : null}
          <div className="direct-choice-options" role="group" aria-label="Available choices">
            {!query.trim() ? (
              <button type="button" aria-pressed={value === ''} onClick={() => choose('')}>
                {placeholder}
                {value === '' ? <Check size={18} aria-hidden="true" /> : null}
              </button>
            ) : null}
            {matching.map((option) => (
              <button
                type="button"
                key={option.id}
                aria-pressed={option.id === value}
                onClick={() => choose(option.id)}
              >
                <span>{option.label}</span>
                {option.id === value ? <Check size={18} aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        </AdminDialog>
      ) : null}
    </div>
  );
}
