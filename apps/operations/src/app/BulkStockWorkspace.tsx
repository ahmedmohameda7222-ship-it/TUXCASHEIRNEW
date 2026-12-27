import { subscribeCanonicalRefresh, createCanonicalRefreshGate } from './canonicalRefresh';
import type { BulkStockBoard, BulkStockBoardItem, BulkStockMutation } from '@tux/application';
import {
  inventoryUnitOptions,
  convertInventoryMicros,
  type InventoryMovementId,
} from '@tux/domain';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { OperationsBulkStockClient } from './sessionClient';
import { syncStatusStore } from './syncStatus';

interface UndoNotice {
  readonly movementId: InventoryMovementId;
  readonly label: string;
  readonly undoUntil: string;
}

function unitText(item: BulkStockBoardItem): string {
  const label = item.unitLabel.trim();
  return label.length === 0 ? 'units' : label;
}

function AddStockDialog({
  item,
  busy,
  error,
  onClose,
  onAdd,
}: {
  readonly item: BulkStockBoardItem;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onAdd: (units: number) => Promise<void>;
}) {
  const [unitsText, setUnitsText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  const options = item.unitOptions ?? inventoryUnitOptions(item.unitLabel);
  const [selectedUnit, setSelectedUnit] = useState(item.unitLabel);
  const factor = options.find((unit) => unit.label === selectedUnit)?.baseMicrosPerUnit;
  const entered = /^\d{1,15}(?:\.\d{1,6})?$/.test(unitsText) ? unitsText.split('.') : null;
  const parsed =
    entered === null
      ? null
      : Number(BigInt(entered[0]!) * 1000000n + BigInt((entered[1] ?? '').padEnd(6, '0')));
  const canonical =
    parsed === null || factor === undefined ? null : convertInventoryMicros(parsed, factor);
  const units =
    canonical !== null && canonical > 0 && canonical % 1_000_000 === 0 ? canonical / 1_000_000 : 0;
  const valid = Number.isSafeInteger(units) && units > 0;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!busy && valid) await onAdd(units);
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="bulk-stock-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={'Add Stock — ' + item.name}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onClose();
          }
          if (event.key !== 'Tab') return;
          const controls = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
            ),
          ];
          const first = controls[0],
            last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first && last) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last && first) {
            event.preventDefault();
            first.focus();
          }
        }}
        onSubmit={(event) => void submit(event)}
      >
        <header className="bulk-stock-dialog-heading">
          <div>
            <h2 id="bulk-stock-add-title">Add Stock</h2>
            <p className="bulk-stock-dialog-subtitle">{item.name}</p>
          </div>
          <button type="button" className="quiet-action" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </header>
        <label className="bulk-stock-quantity-field" htmlFor="bulk-stock-add-units">
          Whole units received
          <input
            id="bulk-stock-add-units"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            ref={inputRef}
            aria-describedby="bulk-stock-conversion"
            value={unitsText}
            placeholder="Quantity"
            disabled={busy}
            onChange={(event) => setUnitsText(event.target.value)}
          />
        </label>
        <label className="bulk-stock-quantity-field">
          Unit
          <select
            aria-label="Stock unit"
            value={selectedUnit}
            disabled={busy}
            onChange={(event) => setSelectedUnit(event.target.value)}
          >
            {options.map((unit) => (
              <option key={unit.label} value={unit.label}>
                {unit.label}
              </option>
            ))}
          </select>
        </label>
        <div className="bulk-stock-conversion" id="bulk-stock-conversion" role="status">
          <strong>
            {valid
              ? units + ' ' + unitText(item) + ' will be added.'
              : unitsText.trim()
                ? 'Must convert to whole ' + unitText(item) + '.'
                : 'Enter a quantity to preview the conversion.'}
          </strong>
          <span>This does not create a Purchase or Expense.</span>
        </div>
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary-action" disabled={busy || !valid}>
          {busy ? 'Saving locally…' : 'Add Stock'}
        </button>
      </form>
    </div>
  );
}

export function BulkStockWorkspace({
  client,
  shopId,
}: {
  readonly client: OperationsBulkStockClient;
  readonly shopId?: string;
}) {
  const [board, setBoard] = useState<BulkStockBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [addItem, setAddItem] = useState<BulkStockBoardItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoNotice | null>(null);
  const syncError = useSyncExternalStore(
    syncStatusStore.subscribe,
    () => syncStatusStore.getSnapshot().lastError,
  );
  const bulkRejection = syncError?.includes('Bulk Stock rejected:') ? syncError : null;
  const bulkRejected = bulkRejection !== null;

  async function load(): Promise<void> {
    setLoading(true);
    setError(null);
    const result = await client.loadBoard();
    setLoading(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setBoard(result.value);
  }

  useEffect(() => {
    void load();
  }, [client]);
  const canonicalReady = !loading && busyItemId === null && addItem === null && undo === null;
  const readiness = useRef({ ready: canonicalReady, revision: 0 });
  if (readiness.current.ready !== canonicalReady)
    readiness.current = { ready: canonicalReady, revision: readiness.current.revision + 1 };
  const canonicalGate = useRef<ReturnType<typeof createCanonicalRefreshGate> | null>(null);
  useEffect(() => {
    const gate = createCanonicalRefreshGate({
      isReady: () => readiness.current.ready,
      revision: () => readiness.current.revision,
      read: () => client.loadBoard(),
      apply: (result) => {
        if (result.ok) setBoard(result.value);
      },
    });
    canonicalGate.current = gate;
    const unsubscribe = subscribeCanonicalRefresh(shopId, 'INVENTORY', gate.request);
    const timer = window.setInterval(gate.request, 30000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
      gate.dispose();
      canonicalGate.current = null;
    };
  }, [client, shopId]);
  useEffect(() => {
    canonicalGate.current?.resume();
  }, [canonicalReady]);
  useEffect(() => {
    if (bulkRejection !== null) canonicalGate.current?.request();
  }, [bulkRejection]);

  useEffect(() => {
    if (undo === null) return;
    const delay = Math.max(0, Date.parse(undo.undoUntil) - Date.now());
    const timer = window.setTimeout(() => setUndo(null), delay);
    return () => window.clearTimeout(timer);
  }, [undo]);

  function showUndo(mutation: BulkStockMutation, label: string): void {
    if (mutation.undoUntil === null) {
      setUndo(null);
      return;
    }
    setUndo({ movementId: mutation.movement.id, label, undoUntil: mutation.undoUntil });
  }

  async function finishOne(item: BulkStockBoardItem): Promise<void> {
    setBusyItemId(item.id);
    setError(null);
    const result = await client.finishOne({ itemId: item.id, commandId: crypto.randomUUID() });
    setBusyItemId(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    showUndo(result.value, `${item.name}: finished 1 ${unitText(item)}`);
    await load();
  }

  async function addStock(item: BulkStockBoardItem, units: number): Promise<void> {
    setBusyItemId(item.id);
    setDialogError(null);
    const result = await client.addStock({
      itemId: item.id,
      units,
      commandId: crypto.randomUUID(),
    });
    setBusyItemId(null);
    if (!result.ok) {
      setDialogError(result.error.message);
      return;
    }
    setAddItem(null);
    showUndo(result.value, `${item.name}: added ${units} ${unitText(item)}`);
    await load();
  }

  async function undoLast(): Promise<void> {
    const current = undo;
    if (current === null) return;
    setBusyItemId('undo');
    setError(null);
    const result = await client.undoMovement({
      movementId: current.movementId,
      commandId: crypto.randomUUID(),
    });
    setBusyItemId(null);
    if (!result.ok) {
      setUndo(null);
      setError(result.error.message);
      return;
    }
    setUndo(null);
    await load();
  }

  return (
    <main className="bulk-stock-workspace" aria-labelledby="bulk-stock-title">
      <header className="bulk-stock-page-heading">
        <div>
          <p className="eyebrow">Physical whole-unit ledger</p>
          <h1 id="bulk-stock-title">Bulk Stock</h1>
          <p>Track whole units received or finished.</p>
        </div>
      </header>
      {bulkRejected ? (
        <p className="form-error bulk-stock-page-error" role="alert">
          A stock action was rejected because available stock changed. Check the physical count
          before recording it again. The rejected action was retained for review, not counted as
          stock.
        </p>
      ) : null}
      {error === null ? null : (
        <p className="form-error bulk-stock-page-error" role="alert">
          {error}
        </p>
      )}

      {loading && board === null ? (
        <p className="bulk-stock-empty">Loading local Bulk Stock…</p>
      ) : board === null || board.items.length === 0 ? (
        <section className="bulk-stock-empty">
          <h2>No active Bulk Stock items</h2>
          <p>Items are configured in TUX Admin, not from the worker Operations screen.</p>
        </section>
      ) : (
        <section className="bulk-stock-grid" aria-label="Bulk Stock items">
          {board.items.map((item) => (
            <article className="bulk-stock-card" key={item.id}>
              <div className="bulk-stock-card-main">
                <h2>{item.name}</h2>
                <strong
                  className="bulk-stock-balance"
                  data-stock-state={
                    item.currentWholeUnits < 0
                      ? 'negative'
                      : item.currentWholeUnits === 0
                        ? 'empty'
                        : 'available'
                  }
                  aria-label={'Current stock: ' + item.currentWholeUnits + ' ' + unitText(item)}
                >
                  {item.currentWholeUnits} <small>{unitText(item)}</small>
                  {item.currentWholeUnits <= 0 ? (
                    <small className="bulk-stock-state-label">
                      {item.currentWholeUnits < 0 ? 'Check count' : 'Out of stock'}
                    </small>
                  ) : null}
                </strong>
              </div>
              <div className="bulk-stock-card-actions">
                <button
                  type="button"
                  className="bulk-stock-finished-action"
                  disabled={busyItemId !== null || item.currentWholeUnits < 1}
                  onClick={() => void finishOne(item)}
                >
                  {busyItemId === item.id ? 'Saving…' : `Finished 1 ${unitText(item)}`}
                </button>
                <button
                  type="button"
                  className="bulk-stock-add-action"
                  disabled={busyItemId !== null}
                  onClick={() => {
                    setDialogError(null);
                    setAddItem(item);
                  }}
                >
                  Add Stock
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {undo === null ? null : (
        <div className="bulk-stock-undo" role="status" aria-live="polite">
          <span>{undo.label}</span>
          <button type="button" disabled={busyItemId !== null} onClick={() => void undoLast()}>
            {busyItemId === 'undo' ? 'Undoing…' : 'Undo'}
          </button>
        </div>
      )}

      {addItem === null ? null : (
        <AddStockDialog
          item={addItem}
          busy={busyItemId !== null}
          error={dialogError}
          onClose={() => {
            if (busyItemId === null) {
              setDialogError(null);
              setAddItem(null);
            }
          }}
          onAdd={(units) => addStock(addItem, units)}
        />
      )}
    </main>
  );
}
