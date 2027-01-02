import { subscribeCanonicalRefresh, createCanonicalRefreshGate } from './canonicalRefresh';
import {
  parseOperationsPurchaseInput,
  type OperationsPurchaseInput,
  type DirectPurchaseWorkspace,
} from '@tux/application';
import {
  moneyMinor,
  resolvePurchasePrice,
  formatPurchasePriceMinor,
  type PurchasePriceDraft,
} from '@tux/domain';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { formatMoneyMinor } from './ordersView';
import type { OperationsPurchasesClient } from './sessionClient';
import type { MenuLayoutExitController } from './unsavedChangesGuard';
import './purchases.css';

type DraftLine = { id: string; itemId: string; unit: string } & PurchasePriceDraft;
const emptyLine = (): DraftLine => ({
  id: crypto.randomUUID(),
  itemId: '',
  unit: '',
  quantity: '',
  price: '',
  totalPrice: '',
  priceBasis: 'unit',
});
function parseFixed(input: string, places: number) {
  const match = input.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match || (match[2]?.length ?? 0) > places)
    throw new Error('Enter valid quantity and price using a decimal point.');
  const result =
    BigInt(match[1]!) * 10n ** BigInt(places) + BigInt((match[2] ?? '').padEnd(places, '0'));
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Amount is too large.');
  return Number(result);
}
const valueText = (n: number, places: number) => {
  const scale = 10n ** BigInt(places),
    value = BigInt(n);
  const fraction = String(value % scale)
    .padStart(places, '0')
    .replace(/0+$/, '');
  return fraction ? `${value / scale}.${fraction}` : String(value / scale);
};
const parseQuantity = (value: string) => {
  try {
    return parseFixed(value, 6);
  } catch {
    return null;
  }
};
const parseMoney = (value: string) => {
  try {
    return parseFixed(value, 2);
  } catch {
    return null;
  }
};
const purchaseDateFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Cairo',
});
function purchaseMoney(minor: number): string {
  // Format the authoritative integer using bigint-backed shared formatting;
  // grouping and a non-breaking currency label are presentation only.
  return formatMoneyMinor(moneyMinor(minor));
}
function usePurchaseViewport(
  workspace: RefObject<HTMLElement | null>,
  footer: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    // Resize-mode mobile browsers report no layout/visual gap; retain the
    // unobscured height while the current width is unchanged.
    let lastWidth = viewport.width;
    let unobscuredHeight = viewport.height;
    const update = () => {
      const root = workspace.current;
      if (!root) return;
      const mobile = window.matchMedia('(max-width: 820px)').matches;
      if (Math.abs(viewport.width - lastWidth) > 2) {
        lastWidth = viewport.width;
        unobscuredHeight = viewport.height;
      } else unobscuredHeight = Math.max(unobscuredHeight, viewport.height);
      const inset =
        mobile && viewport.scale === 1
          ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
          : 0;
      root.style.setProperty('--purchase-keyboard-inset', inset + 'px');
      root.dataset.keyboardOpen = inset > 60 ? 'true' : 'false';
      cancelAnimationFrame(frame);
      // The sticky payment footer is kept above the keyboard. If the browser
      // scrolled a focused field beneath it, move only that field into view.
      if (mobile && (inset > 60 || unobscuredHeight - viewport.height > 60)) {
        frame = requestAnimationFrame(() => {
          const field = document.activeElement;
          const bar = footer.current;
          if (
            !(field instanceof HTMLElement) ||
            !root.contains(field) ||
            !field.matches('input, textarea') ||
            !bar
          )
            return;
          const overlap =
            field.getBoundingClientRect().bottom + 12 - bar.getBoundingClientRect().top;
          if (overlap > 0) window.scrollBy(0, overlap);
        });
      }
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [workspace, footer]);
}
function recover(key: string): OperationsPurchaseInput | null {
  try {
    const value = localStorage.getItem(key);
    return value ? parseOperationsPurchaseInput(JSON.parse(value)) : null;
  } catch {
    return null;
  }
}
export function PurchasesWorkspace({
  client,
  shopId,
  workerId,
  workerName,
  onBack,
  onExitControllerChange,
}: {
  client: OperationsPurchasesClient;
  shopId: string;
  workerId: string;
  workerName: string;
  onBack?: () => void;
  onExitControllerChange?: (controller: MenuLayoutExitController) => void;
}) {
  const workspaceRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  usePurchaseViewport(workspaceRef, footerRef);
  const storageKey = 'tux:pending-purchase:' + shopId + ':' + workerId;
  const [pending, setPending] = useState<OperationsPurchaseInput | null>(() => recover(storageKey));
  const [lines, setLines] = useState<DraftLine[]>(() =>
    pending
      ? pending.lines.map((line) => ({
          id: crypto.randomUUID(),
          itemId: line.inventoryItemId,
          unit: line.purchaseUnitLabel,
          quantity: valueText(line.quantityMicros, 6),
          price:
            line.totalCostMinor === undefined ? formatPurchasePriceMinor(line.unitCostMinor) : '',
          totalPrice:
            line.totalCostMinor === undefined ? '' : formatPurchasePriceMinor(line.totalCostMinor),
          priceBasis: line.totalCostMinor === undefined ? 'unit' : 'total',
        }))
      : [emptyLine()],
  );
  const [supplier, setSupplier] = useState(pending?.supplierId ?? '');
  const [note, setNote] = useState(pending?.note ?? '');
  const [paidFrom, setPaidFrom] = useState<'CASH' | 'OTHER'>(pending?.paidFrom ?? 'CASH');
  const [workspace, setWorkspace] = useState<DirectPurchaseWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const hasDraft =
    supplier !== '' ||
    note.trim() !== '' ||
    paidFrom !== 'CASH' ||
    lines.length !== 1 ||
    lines.some((line) => line.itemId || line.quantity || line.price || line.totalPrice);
  useLayoutEffect(() => {
    if (!onExitControllerChange) return;
    onExitControllerChange({
      state: {
        lifecycle: busy ? 'SAVING' : 'EDITING',
        dirty: pending === null && Boolean(hasDraft),
      },
      discard: () => {
        if (pending !== null || busy) return;
        setLines([emptyLine()]);
        setSupplier('');
        setNote('');
        setPaidFrom('CASH');
        setError(null);
      },
    });
    return () =>
      onExitControllerChange({
        state: { lifecycle: 'CLOSED', dirty: false },
        discard: () => undefined,
      });
  }, [busy, hasDraft, pending, onExitControllerChange]);
  const reload = async () => {
    setLoading(true);
    try {
      setWorkspace(await client.loadWorkspace({ shopId, workerId }));
    } catch {
      setError('Could not load purchases. Reconnect and retry.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void reload();
  }, [client]);
  const canonicalReady = !loading && !busy && !hasDraft && pending === null;
  const readiness = useRef({ ready: canonicalReady, revision: 0 });
  if (readiness.current.ready !== canonicalReady)
    readiness.current = { ready: canonicalReady, revision: readiness.current.revision + 1 };
  const gateRef = useRef<ReturnType<typeof createCanonicalRefreshGate> | null>(null);
  useEffect(() => {
    const gate = createCanonicalRefreshGate({
      isReady: () => readiness.current.ready,
      revision: () => readiness.current.revision,
      read: () => client.loadWorkspace({ shopId, workerId }),
      apply: setWorkspace,
    });
    gateRef.current = gate;
    const off = subscribeCanonicalRefresh(shopId, 'PURCHASING', gate.request);
    const offInventory = subscribeCanonicalRefresh(shopId, 'INVENTORY', gate.request);
    return () => {
      off();
      offInventory();
      gate.dispose();
      gateRef.current = null;
    };
  }, [client, shopId, workerId]);
  useEffect(() => {
    gateRef.current?.resume();
  }, [canonicalReady]);
  const edit = (id: string, fields: Partial<DraftLine>) => {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...fields } : line)));
    setSuccess(null);
  };
  const prices = lines.map((line) => resolvePurchasePrice(line, parseQuantity, parseMoney));
  const total = prices.reduce((sum, line) => sum + (line?.totalMinor ?? 0), 0);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lock.current) return;
    let input: OperationsPurchaseInput;
    setError(null);
    setSuccess(null);
    try {
      input =
        pending ??
        parseOperationsPurchaseInput({
          commandId: crypto.randomUUID(),
          supplierId: supplier || null,
          note: note.trim() || null,
          paidFrom,
          lines: lines.map((line, index) => {
            const price = prices[index];
            if (!price) throw new Error('Enter a valid quantity and price.');
            return {
              inventoryItemId: line.itemId,
              purchaseUnitLabel: line.unit,
              quantityMicros: price.quantityMicros,
              unitCostMinor: price.unitCostMinor,
              ...(price.totalCostMinor !== undefined
                ? { totalCostMinor: price.totalCostMinor }
                : {}),
            };
          }),
        });
      // Persist before the request. If storage is unavailable, do not send a mutation we cannot safely retry.
      localStorage.setItem(storageKey, JSON.stringify(input));
      setPending(input);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Check purchase details.');
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const result = await client.recordPurchase(input, { shopId, workerId });
      if (!result.ok && result.code === 'idempotency_conflict')
        throw new Error('Purchase needs reconciliation.');
      if (!result.ok) {
        // Only a definitive server rejection clears the retry snapshot.
        localStorage.removeItem(storageKey);
        setPending(null);
        setError(
          result.code === 'business_day_recovery_required'
            ? 'Previous Business Day is still open. Complete End Day before recording purchases.'
            : 'Purchase not recorded: ' + result.code.replaceAll('_', ' ').toLowerCase() + '.',
        );
        return;
      }
      localStorage.removeItem(storageKey);
      setPending(null);
      setLines([emptyLine()]);
      setSupplier('');
      setNote('');
      setSuccess('Purchase recorded. Inventory has been updated.');
      await reload();
    } catch {
      setError(
        'The purchase was not confirmed. Retry this same submission to avoid duplicate stock or payments.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <main ref={workspaceRef} className="purchases-workspace">
      <header className="purchase-heading">
        {onBack ? (
          <button
            type="button"
            className="quiet-action purchase-back"
            aria-label="Back to Orders"
            disabled={busy}
            onClick={onBack}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path
                d="m14 6-6 6 6 6"
                stroke="currentColor"
                strokeWidth="2"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : null}
        <div>
          <h1>Purchases</h1>
          <p>Record items already bought and paid for.</p>
        </div>
        <button
          className="secondary-action"
          type="button"
          disabled={loading || busy}
          onClick={() => void reload()}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>
      {error && (
        <p className="purchase-error" role="alert">
          {error}
        </p>
      )}
      {success && (
        <p className="purchase-success" role="status">
          {success}
        </p>
      )}
      {pending && (
        <p className="purchase-pending" role="status">
          A purchase is awaiting confirmation. Retry the original submission before making another
          purchase.
        </p>
      )}
      <form className="purchase-card" aria-busy={busy} onSubmit={(e) => void submit(e)}>
        <h2>New purchase</h2>
        <p className="purchase-actor">Recorded by {workerName}</p>
        <fieldset disabled={busy || pending !== null || !workspace} className="purchase-fields">
          <label>
            Supplier (optional)
            <select
              aria-label="Supplier (optional)"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
            >
              <option value="">No supplier</option>
              {workspace?.suppliers
                .filter((s) => s.active)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </label>
          {lines.map((line, index) => {
            const item = workspace?.inventoryItems.find((item) => item.id === line.itemId);
            return (
              <div key={line.id} className="purchase-line">
                <label>
                  Item {index + 1}
                  <select
                    aria-label={`Item ${index + 1}`}
                    required
                    value={line.itemId}
                    onChange={(e) => {
                      const selected = workspace?.inventoryItems.find(
                        (i) => i.id === e.target.value,
                      );
                      edit(line.id, {
                        itemId: e.target.value,
                        unit:
                          selected?.purchaseUnits.find((u) => u.label === selected.unitLabel)
                            ?.label ??
                          selected?.purchaseUnits[0]?.label ??
                          '',
                      });
                    }}
                  >
                    <option value="">Choose inventory item</option>
                    {workspace?.inventoryItems.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Unit {index + 1}
                  <select
                    aria-label={`Unit ${index + 1}`}
                    required
                    value={line.unit}
                    disabled={!item}
                    onChange={(e) => edit(line.id, { unit: e.target.value })}
                  >
                    <option value="">Choose unit</option>
                    {item?.purchaseUnits.map((unit) => (
                      <option key={unit.label} value={unit.label}>
                        {unit.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Quantity {index + 1}
                  <input
                    aria-label={`Quantity ${index + 1}`}
                    required
                    inputMode="decimal"
                    value={line.quantity}
                    placeholder="Quantity"
                    onChange={(e) => edit(line.id, { quantity: e.target.value })}
                  />
                </label>
                <label>
                  Price per unit {index + 1} (EGP)
                  <input
                    aria-label={`Price per unit ${index + 1} (EGP)`}
                    required
                    inputMode="decimal"
                    value={
                      line.priceBasis === 'unit' ? line.price : (prices[index]?.unitText ?? '')
                    }
                    placeholder="0.00"
                    onChange={(e) =>
                      edit(line.id, { price: e.target.value, priceBasis: 'unit', totalPrice: '' })
                    }
                  />
                </label>
                <label>
                  Total cost {index + 1} (EGP)
                  <input
                    aria-label={`Total cost ${index + 1} (EGP)`}
                    required
                    inputMode="decimal"
                    placeholder="0.00"
                    value={
                      line.priceBasis === 'total'
                        ? line.totalPrice
                        : (prices[index]?.totalText ?? '')
                    }
                    onChange={(e) =>
                      edit(line.id, { totalPrice: e.target.value, priceBasis: 'total', price: '' })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="secondary-action"
                  disabled={lines.length === 1}
                  aria-label={'Remove item ' + (index + 1)}
                  onClick={() => setLines((current) => current.filter((l) => l.id !== line.id))}
                >
                  Remove
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="secondary-action"
            disabled={lines.length >= 50}
            onClick={() => setLines((current) => [...current, emptyLine()])}
          >
            + Add item
          </button>
          <label>
            Payment source
            <select
              aria-label="Payment source"
              value={paidFrom}
              onChange={(e) => setPaidFrom(e.target.value as 'CASH' | 'OTHER')}
            >
              <option value="CASH">Cash from drawer</option>
              <option value="OTHER">Paid outside drawer</option>
            </select>
          </label>
          <label>
            Note (optional)
            <textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </label>
        </fieldset>
        <footer ref={footerRef} className="purchase-total">
          <div>
            <span>Total paid</span>
            <strong>{Number.isSafeInteger(total) ? purchaseMoney(total) : 'Invalid total'}</strong>
          </div>
          <button
            className="primary-action"
            type="submit"
            disabled={busy || (!pending && !workspace)}
          >
            {busy ? 'Recording…' : pending ? 'Retry purchase' : 'Record purchase'}
          </button>
        </footer>
      </form>
      <section className="purchase-card">
        <h2>Recent purchases</h2>
        {loading && !workspace ? (
          <p role="status">Loading purchases…</p>
        ) : workspace?.purchases.length ? (
          <ul className="purchase-history">
            {workspace.purchases.map((p) => (
              <li key={p.id}>
                <div>
                  <strong>{p.lines.map((l) => l.itemName).join(', ')}</strong>
                  <p>
                    {p.actorName} ·{' '}
                    <time dateTime={p.createdAt}>
                      {purchaseDateFormat.format(new Date(p.createdAt))}
                    </time>
                    {p.supplierName ? ' · ' + p.supplierName : ''}
                  </p>
                  {p.status === 'CANCELLED' && <small>Cancelled</small>}
                </div>
                <strong className="purchase-history-money">{purchaseMoney(p.totalMinor)}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p>{workspace ? 'No purchases recorded yet.' : 'Purchase history unavailable.'}</p>
        )}
      </section>
    </main>
  );
}
