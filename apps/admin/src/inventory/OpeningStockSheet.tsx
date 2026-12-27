import type { AdminInventoryItem } from '@tux/admin-contracts';
import { useState } from 'react';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { OpeningStockFields } from './OpeningStockFields';
import {
  emptyOpeningStock,
  parseOpeningStockDraft,
  type OpeningStockPayload,
} from './openingStock';

export function OpeningStockSheet({
  item,
  pending,
  error,
  onCancel,
  onSubmit,
}: {
  item: AdminInventoryItem;
  pending: boolean;
  error: string | null;
  onCancel(): void;
  onSubmit(payload: OpeningStockPayload, expectedVersion: number): void;
}) {
  const [draft, setDraft] = useState(() => emptyOpeningStock(item.unitLabel));
  const [validation, setValidation] = useState<string | null>(null);
  const [expectedVersion] = useState(item.definitionVersion);
  const stillEligible =
    item.active && item.openingStockEligible === true && item.definitionVersion === expectedVersion;
  return (
    <AdminDialog
      open
      variant="sheet"
      title="Opening stock"
      description={`${item.name} · Record the existing physical stock once.`}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
      footer={
        <>
          <button
            className="admin-primary-button"
            type="button"
            disabled={pending || !stillEligible}
            onClick={() => {
              if (pending || !stillEligible) return;
              const parsed = parseOpeningStockDraft(draft, item.unitLabel, item.conversions, false);
              if (!parsed.ok) {
                setValidation(parsed.error);
                return;
              }
              if (!parsed.payload) return;
              setValidation(null);
              onSubmit(parsed.payload, expectedVersion);
            }}
          >
            {pending ? 'Recording…' : 'Record opening stock'}
          </button>
          <button
            className="admin-secondary-button"
            type="button"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </button>
        </>
      }
    >
      {!stillEligible ? (
        <p role="alert">
          This item changed or its opening stock has already been recorded. Close and reopen to
          review the current balances.
        </p>
      ) : null}
      <OpeningStockFields
        baseUnit={item.unitLabel}
        conversions={item.conversions}
        draft={draft}
        onChange={(next) => {
          setDraft(next);
          setValidation(null);
        }}
        onError={setValidation}
        pending={pending || !stillEligible}
        optional={false}
      />
      {validation || error ? <p role="alert">{validation || error}</p> : null}
    </AdminDialog>
  );
}
