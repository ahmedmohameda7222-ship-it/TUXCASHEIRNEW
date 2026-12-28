import { useEffect, useRef, useState } from 'react';
import { createEmptyOrderDraft } from '@tux/application';
import {
  addProductUnit,
  decrementProductUnit,
  decrementDraftLine,
  duplicateDraftLineUnit,
  replaceDraftLineCustomization,
  productQuantityInDraft,
  hasMeaningfulOrderDraft,
  instant,
  parseEntityId,
  validateOrderDraft,
  type DraftLineId,
  type DraftLineCustomization,
  type OrderDraft,
  type OperationsConfigurationSnapshot,
  type ProductId,
} from '@tux/domain';
import type { SecondaryReadyHttpGateway } from '@tux/sync';
import { MenuProductCard } from './MenuProductCard';
import { OrdersCart } from './OrdersCart';
import { ProductCustomizer, type ProductCustomizerTarget } from './ProductCustomizer';
import { nextDraftAddedSequence } from './ordersView';
import {
  clearManagedDraftAfterAuthorization,
  managedDraftKey,
  readManagedDraft,
  saveManagedDraft,
  type ManagedDraftRecord,
  type ManagedDraftScope,
} from './managedPosDraft';

const rejectionMessages: Record<string, string> = {
  STOCK_UNAVAILABLE: 'Not enough stock. Review the cart and submit a new order.',
  STALE_CONFIGURATION: 'The menu has changed. Start a fresh order with the current menu.',
  WORKER_NOT_AUTHORIZED: 'Your sign-in is no longer active. Sign in again.',
  BUSINESS_DAY_RECOVERY_REQUIRED: 'Close the previous Business Day before placing another order.',
};
function message(reason: string | null) {
  return (
    (reason && rejectionMessages[reason]) || 'The order was not accepted. Review it and try again.'
  );
}
function makeDraft(
  scope: ManagedDraftScope,
  configuration: OperationsConfigurationSnapshot,
  key: string = crypto.randomUUID(),
) {
  return createEmptyOrderDraft({
    shopId: scope.shopId,
    businessDayId: scope.dayId,
    draftScopeId: scope.workerSessionId,
    configuration,
    now: instant(new Date()),
    checkoutIntentKey: key,
  });
}
export function ManagedPosWorkspace({
  scope,
  gateway,
  configurationVersion,
  onBack,
}: {
  readonly scope: ManagedDraftScope;
  readonly gateway: SecondaryReadyHttpGateway;
  readonly configurationVersion: number;
  readonly onBack: () => void;
}) {
  const [record, setRecord] = useState<ManagedDraftRecord | null>(null),
    [config, setConfig] = useState<OperationsConfigurationSnapshot | null>(null),
    [registered, setRegistered] = useState(false),
    [busy, setBusy] = useState(false),
    [initializing, setInitializing] = useState(true),
    [error, setError] = useState<string | null>(null),
    [category, setCategory] = useState<string | null>(null),
    [search, setSearch] = useState(''),
    [customizer, setCustomizer] = useState<ProductCustomizerTarget | null>(null),
    [showIssues, setShowIssues] = useState(false),
    [notice, setNotice] = useState<string | null>(null),
    [mobileCartOpen, setMobileCartOpen] = useState(false);
  const currentRef = useRef<ManagedDraftRecord | null>(null),
    active = useRef(true),
    operation = useRef(false),
    lockOwner = useRef(false);
  const key = managedDraftKey(scope);
  function persist(next: ManagedDraftRecord) {
    const saved = saveManagedDraft(localStorage, scope, next);
    currentRef.current = saved;
    setRecord(saved);
    return saved;
  }
  async function register(next: ManagedDraftRecord) {
    const status = await gateway.registerPosDraft(next.draft.checkoutIntentKey);
    if (status !== 'OPEN' && next.phase === 'EDITING')
      throw Error('This cart is no longer open. The saved cart has been preserved.');
    setRegistered(true);
  }
  async function load(isCurrent: () => boolean = () => active.current) {
    setInitializing(true);
    setError(null);
    try {
      const loaded = readManagedDraft(localStorage, scope);
      if (loaded) {
        if (loaded.phase !== 'EDITING') setRegistered(true);
        currentRef.current = loaded;
        setRecord(loaded);
      }
      const bundle = await gateway.readPosConfiguration(configurationVersion);
      if (!isCurrent()) return;
      const nextConfig = {
        ...bundle.snapshot,
        orderTypes: bundle.snapshot.orderTypes.filter((t) => t.active && t.behavior !== 'DELIVERY'),
      };
      setConfig(nextConfig);
      const next =
        loaded ??
        persist({
          draft: makeDraft(scope, nextConfig),
          configurationVersion: nextConfig.version,
          commandId: null,
          phase: 'EDITING',
          rejectionReason: null,
        });
      if (next.phase === 'EDITING') await register(next);
      else setRegistered(true);
    } catch (e) {
      if (isCurrent()) setError(e instanceof Error ? e.message : 'Could not open the saved cart.');
    } finally {
      if (isCurrent()) setInitializing(false);
    }
  }
  useEffect(() => {
    let release: () => void = () => {};
    let cancelled = false;
    active.current = true;
    if (!navigator.locks) {
      setError('This browser cannot safely open the order cart.');
      setInitializing(false);
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3000);
    void navigator.locks
      .request(key, { signal: controller.signal }, async (lock) => {
        clearTimeout(timeout);
        if (cancelled) return;
        if (!lock) {
          setError('This order cart is already open on this device.');
          setInitializing(false);
          return;
        }
        if (!active.current) return;
        lockOwner.current = true;
        const hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        await load(() => !cancelled && active.current);
        await hold;
      })
      .catch(() => {
        if (!cancelled && active.current) {
          setError('This order cart is already open on this device.');
          setInitializing(false);
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
      active.current = false;
      lockOwner.current = false;
      release();
    };
    // The parent remounts this workspace for each scoped device/day/worker.
  }, [key]);
  async function work(fn: () => Promise<void>) {
    if (operation.current || !lockOwner.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (active.current) {
        if (currentRef.current?.phase === 'SUBMITTED') setNotice('Still waiting for confirmation.');
        else
          setError(
            e instanceof Error ? e.message : 'Could not verify the order. The cart is saved.',
          );
      }
    } finally {
      operation.current = false;
      if (active.current) setBusy(false);
    }
  }
  function mutate(fn: (draft: OrderDraft) => OrderDraft) {
    const old = currentRef.current;
    if (
      !old ||
      old.phase !== 'EDITING' ||
      !registered ||
      !config ||
      old.configurationVersion !== config.version ||
      operation.current
    )
      return;
    try {
      persist({
        ...old,
        draft: {
          ...fn(old.draft),
          revision: old.draft.revision + 1,
          updatedAt: instant(new Date()),
        },
      });
      setNotice(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this cart.');
    }
  }
  function add(productId: ProductId, customization?: DraftLineCustomization) {
    if (!config) return;
    mutate((draft) =>
      addProductUnit({
        draft,
        configuration: config,
        productId,
        lineId: parseEntityId<DraftLineId>(crypto.randomUUID()),
        addedSequence: nextDraftAddedSequence(draft),
        ...(customization === undefined ? {} : { customization }),
      }),
    );
  }
  async function applyStatus(
    result: Awaited<ReturnType<SecondaryReadyHttpGateway['status']>>,
    old: ManagedDraftRecord,
  ) {
    if (result.commandId !== old.commandId)
      throw Error('Order confirmation does not match the saved cart.');
    if (result.state === 'ACKNOWLEDGED') {
      clearManagedDraftAfterAuthorization(localStorage, scope, old);
      currentRef.current = null;
      if (active.current) {
        setRecord(null);
        onBack();
      }
    } else if (result.state === 'REJECTED')
      persist({ ...old, phase: 'REJECTED', rejectionReason: result.reason });
    else setNotice('Order submitted. Waiting for confirmation.');
  }
  async function submit() {
    await work(async () => {
      let next = currentRef.current;
      if (!next || !registered || next.phase === 'REJECTED') return;
      if (next.phase === 'EDITING') {
        if (!config || next.configurationVersion !== config.version)
          throw Error('The menu has changed. Review the saved cart.');
        const v = validateOrderDraft(next.draft, config, 'POS');
        if (!v.valid) {
          setShowIssues(true);
          return;
        }
        next = persist({
          ...next,
          phase: 'SUBMITTED',
          commandId: crypto.randomUUID(),
          rejectionReason: null,
        });
      }
      if (!next.commandId) throw Error('Saved order identity is missing.');
      await applyStatus(
        await gateway.submitPos(next.commandId, next.configurationVersion, next.draft),
        next,
      );
    });
  }
  useEffect(() => {
    if (record?.phase !== 'SUBMITTED' || !record.commandId || busy || initializing) return;
    let stopped = false;
    let timer: number;
    async function tick() {
      if (stopped) return;
      if (
        document.visibilityState === 'visible' &&
        !operation.current &&
        currentRef.current?.phase === 'SUBMITTED'
      ) {
        const saved = currentRef.current;
        operation.current = true;
        try {
          const result = await gateway.status(saved.commandId!);
          if (!stopped) await applyStatus(result, saved);
        } catch {
          if (!stopped) setNotice('Waiting for confirmation. The saved order can be retried.');
        } finally {
          operation.current = false;
        }
      }
      if (!stopped) timer = window.setTimeout(tick, 1800);
    }
    timer = window.setTimeout(tick, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [record?.phase, record?.commandId, busy, initializing]);
  async function discard(continueWithCart = false) {
    await work(async () => {
      const old = currentRef.current;
      if (!old || old.phase === 'SUBMITTED') return;
      await gateway.resolvePosDraft(old.draft.checkoutIntentKey);
      if (continueWithCart && config) {
        const fresh = makeDraft(scope, config);
        const draft = {
          ...old.draft,
          checkoutIntentKey: fresh.checkoutIntentKey,
          revision: 0,
          updatedAt: fresh.updatedAt,
        };
        const next = persist({
          draft,
          configurationVersion: config.version,
          commandId: null,
          phase: 'EDITING',
          rejectionReason: null,
        });
        setRegistered(false);
        await register(next);
        setNotice(null);
        setShowIssues(true);
      } else {
        clearManagedDraftAfterAuthorization(localStorage, scope, old);
        currentRef.current = null;
        setRecord(null);
        onBack();
      }
    });
  }
  function back() {
    if (operation.current) return;
    const old = currentRef.current;
    if (old?.phase === 'EDITING' && !hasMeaningfulOrderDraft(old.draft)) {
      void discard();
      return;
    }
    onBack();
  }
  const cartQuantity = record?.draft.lines.reduce((sum, line) => sum + line.quantity, 0) ?? 0;
  const changed = !!record && !!config && record.configurationVersion !== config.version;
  const disabled = busy || !registered || record?.phase !== 'EDITING' || changed;
  const issues =
    record && config && showIssues ? validateOrderDraft(record.draft, config, 'POS') : null;
  return (
    <main
      className={`managed-pos-workspace${record?.phase === 'SUBMITTED' || record?.phase === 'REJECTED' ? ' managed-pos-workspace--status' : ''}`}
      aria-label="New counter order"
    >
      <header className="managed-pos-header">
        <button className="secondary-action" disabled={busy} onClick={back}>
          Back to orders
        </button>
        <h1>New order</h1>
      </header>
      {initializing ? <p role="status">Opening your order…</p> : null}
      {error && record?.phase !== 'SUBMITTED' ? (
        <p role="alert" className="managed-pos-message">
          {error}
        </p>
      ) : null}
      {notice && record?.phase !== 'SUBMITTED' ? (
        <p role="status" className="managed-pos-message">
          {notice}
        </p>
      ) : null}
      {!registered && !initializing && lockOwner.current ? (
        <button className="secondary-action" onClick={() => void load()}>
          Retry opening order
        </button>
      ) : null}
      {record?.phase === 'SUBMITTED' ? (
        <section className="managed-pos-pending">
          <h2>Waiting for confirmation</h2>
          <p>Your order is saved. You do not need to enter it again.</p>
          <ul className="managed-pos-summary">
            {record.draft.lines.map((line) => (
              <li key={line.id}>
                <span>{line.productName}</span>
                <strong>× {line.quantity}</strong>
              </li>
            ))}
          </ul>
          {notice ? (
            <p role="status" className="managed-pos-progress">
              {notice}
            </p>
          ) : null}
          <button className="primary-action" disabled={busy} onClick={() => void submit()}>
            Retry same order
          </button>
        </section>
      ) : null}
      {record?.phase === 'REJECTED' ? (
        <section className="managed-pos-pending">
          <h2>Order not accepted</h2>
          <p>{message(record.rejectionReason)}</p>
          <ul className="managed-pos-summary">
            {record.draft.lines.map((line) => (
              <li key={line.id}>
                <span>{line.productName}</span>
                <strong>× {line.quantity}</strong>
              </li>
            ))}
          </ul>
          <button
            className="primary-action"
            disabled={busy || !config}
            onClick={() => void discard(true)}
          >
            Review cart for a new order
          </button>
          <button className="secondary-action" disabled={busy} onClick={() => void discard()}>
            Discard cart
          </button>
        </section>
      ) : null}
      {changed && record?.phase === 'EDITING' ? (
        <section className="managed-pos-pending">
          <p>
            The menu changed. This old cart is preserved; review the items in a new cart before
            submitting.
          </p>
          <button className="secondary-action" disabled={busy} onClick={() => void discard(true)}>
            Review cart with current menu
          </button>
        </section>
      ) : null}
      {record?.phase === 'EDITING' && config ? (
        <div className={`managed-pos-grid${mobileCartOpen ? ' managed-pos-grid--cart' : ''}`}>
          <section className="managed-pos-menu">
            <label>
              Search products
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search"
              />
            </label>
            <nav aria-label="Categories">
              <button
                type="button"
                aria-pressed={category === null}
                onClick={() => setCategory(null)}
              >
                All
              </button>
              {config.categories
                .filter((c) => c.active)
                .map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    aria-pressed={category === c.id}
                    onClick={() => setCategory(c.id)}
                  >
                    {c.name}
                  </button>
                ))}
            </nav>
            <div className="product-grid">
              {config.products
                .filter(
                  (p) =>
                    p.active &&
                    (!category || p.categoryId === category) &&
                    p.name.toLowerCase().includes(search.toLowerCase()),
                )
                .map((p) => (
                  <MenuProductCard
                    key={p.id}
                    product={p}
                    quantity={productQuantityInDraft(record.draft, p.id)}
                    busy={disabled}
                    onQuickInfo={() => {
                      if (!disabled) setCustomizer({ kind: 'ADD', productId: p.id });
                    }}
                    onAdd={() =>
                      p.isCombo ? setCustomizer({ kind: 'ADD', productId: p.id }) : add(p.id)
                    }
                    onDecrement={() => mutate((d) => decrementProductUnit(d, p.id))}
                    onExtras={() =>
                      setCustomizer({ kind: 'ADD', productId: p.id, focusSection: 'EXTRAS' })
                    }
                  />
                ))}
            </div>
          </section>
          <div className="managed-pos-cart-region">
            <button
              type="button"
              className="secondary-action managed-pos-cart-back"
              onClick={() => setMobileCartOpen(false)}
            >
              Back to menu
            </button>
            <OrdersCart
              draft={record.draft}
              configuration={config}
              busy={disabled}
              placing={busy}
              issues={issues && !issues.valid ? issues.issues : []}
              onMutate={mutate}
              onEditLine={(lineId) => setCustomizer({ kind: 'EDIT', lineId })}
              onEditLineExtras={(lineId) =>
                setCustomizer({ kind: 'EDIT', lineId, focusSection: 'EXTRAS' })
              }
              onDecrementLine={(lineId) => mutate((d) => decrementDraftLine(d, lineId))}
              onIncrementLine={(lineId) =>
                mutate((d) =>
                  duplicateDraftLineUnit({
                    draft: d,
                    configuration: config,
                    lineId,
                    newLineId: parseEntityId<DraftLineId>(crypto.randomUUID()),
                    addedSequence: nextDraftAddedSequence(d),
                  }),
                )
              }
              onClear={() => mutate((d) => makeDraft(scope, config, d.checkoutIntentKey))}
              onDeliveryPhoneCommit={() => {}}
              onPlace={submit}
            />
          </div>
          <button
            type="button"
            className="primary-action managed-pos-cart-toggle"
            aria-expanded={mobileCartOpen}
            onClick={() => setMobileCartOpen(true)}
          >
            View cart · {cartQuantity} {cartQuantity === 1 ? 'item' : 'items'}
          </button>
        </div>
      ) : null}
      {customizer && record && config && !disabled ? (
        <ProductCustomizer
          target={customizer}
          draft={record.draft}
          configuration={config}
          busy={busy}
          onCancel={() => setCustomizer(null)}
          onSubmit={(c) => {
            if (customizer.kind === 'ADD') add(customizer.productId, c);
            else
              mutate((draft) =>
                replaceDraftLineCustomization({
                  draft,
                  lineId: customizer.lineId,
                  configuration: config,
                  customization: c,
                }),
              );
            setCustomizer(null);
          }}
        />
      ) : null}
    </main>
  );
}
