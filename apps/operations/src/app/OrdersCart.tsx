import {
  ZERO_MONEY,
  addMoney,
  applyDeliveryZone,
  calculateCheckoutPricing,
  calculateDraftLineTotal,
  parseEntityId,
  parsePoundsToMinor,
  paymentMethodAllowedForDeliveryZone,
  paymentMethodSupportsChannel,
  preparePaymentParts,
  resolveEffectiveCheckoutPolicy,
  selectPosDeliveryZone,
  subtractMoney,
  suggestCashTenders,
  type CustomerContact,
  type DraftLineId,
  type MoneyMinor,
  type OperationsConfigurationSnapshot,
  type OrderDraft,
  type OrderTypeId,
  type OrderValidationIssue,
  type PaymentMethod,
  type PaymentMethodId,
} from '@tux/domain';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { EditPencilIcon, MessageIcon, PlusCircleIcon, TagIcon } from './icons';
import { PosDeliveryMap } from './PosDeliveryMap';
import {
  confirmPosLocation,
  editPosAddress,
  chooseManualZone,
  chooseCustomZone,
} from './posDeliverySelection';
import { MoneyInput, OptionalMoneyInput } from './MoneyInput';
import { formatMoneyMinor, moneyMinorInputValue } from './ordersView';

export type DraftMutation = (draft: OrderDraft) => OrderDraft;
export type SplitCheckoutExpectation = {
  readonly amountAMinor: MoneyMinor;
  readonly totalMinor: MoneyMinor;
};
type SplitEdit = { side: 'A' | 'B'; raw: string; intent: string; committed: boolean };

function DraftTextField({
  id,
  label,
  value,
  multiline = false,
  placeholder,
  disabled,
  onCommit,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly multiline?: boolean;
  readonly placeholder?: string;
  readonly disabled: boolean;
  readonly onCommit: (value: string) => void;
}) {
  const [raw, setRaw] = useState(value);
  const focused = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    // A customer lookup or another saved draft field may finish while the
    // operator types; don't replace uncommitted text with a previous snapshot.
    if (!focused.current || !dirty.current) setRaw(value);
  }, [value]);

  const common = {
    id,
    value: raw,
    placeholder,
    disabled,
    onFocus: () => {
      focused.current = true;
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      dirty.current = true;
      setRaw(event.target.value);
    },
    onBlur: () => {
      focused.current = false;
      if (dirty.current) {
        dirty.current = false;
        onCommit(raw);
      } else setRaw(value);
    },
  };

  return (
    <label className="field-stack" htmlFor={id}>
      <span>{label}</span>
      {multiline ? <textarea {...common} rows={3} /> : <input {...common} type="text" />}
    </label>
  );
}

function SectionIssues({
  issues,
  paths,
}: {
  readonly issues: readonly OrderValidationIssue[];
  readonly paths: readonly string[];
}) {
  const matching = issues.filter((issue) => paths.some((path) => issue.path === path));
  if (matching.length === 0) return null;
  return (
    <div className="section-errors" role="alert">
      {matching.map((issue) => (
        <p key={`${issue.path}:${issue.code}`}>{issue.message}</p>
      ))}
    </div>
  );
}

function activePaymentMethods(
  configuration: OperationsConfigurationSnapshot,
  deliveryZoneId: OrderDraft['delivery']['zoneId'],
): readonly PaymentMethod[] {
  return configuration.paymentMethods
    .filter(
      (method) =>
        method.active &&
        method.logicType !== 'CARD' &&
        paymentMethodSupportsChannel(method, 'POS') &&
        paymentMethodAllowedForDeliveryZone(
          method,
          deliveryZoneId,
          configuration.settings?.paymentMethodZoneRules,
        ),
    )
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

function methodById(
  methods: readonly PaymentMethod[],
  methodId: PaymentMethodId,
): PaymentMethod | null {
  return methods.find((method) => method.id === methodId) ?? null;
}

function CashEditor({
  idPrefix,
  label,
  allocatedMinor,
  receivedMinor,
  busy,
  onCommit,
}: {
  readonly idPrefix: string;
  readonly label: string;
  readonly allocatedMinor: MoneyMinor;
  readonly receivedMinor: MoneyMinor | null;
  readonly busy: boolean;
  readonly onCommit: (value: MoneyMinor | null) => void;
}) {
  const suggestions = useMemo(() => suggestCashTenders(allocatedMinor), [allocatedMinor]);
  const changeMinor =
    receivedMinor !== null && receivedMinor >= allocatedMinor
      ? subtractMoney(receivedMinor, allocatedMinor)
      : null;

  return (
    <div className="cash-editor">
      <OptionalMoneyInput
        id={`${idPrefix}-cash-received`}
        label={label}
        value={receivedMinor}
        disabled={busy}
        compact
        onCommit={onCommit}
      />
      {suggestions.length > 0 ? (
        <div className="tender-suggestions" aria-label="Smart Cash tenders">
          {suggestions.map((suggestion) => (
            <button
              type="button"
              key={suggestion.totalMinor}
              disabled={busy}
              onClick={() => onCommit(suggestion.totalMinor)}
              title={suggestion.notesMinor.map(formatMoneyMinor).join(' + ')}
            >
              {formatMoneyMinor(suggestion.totalMinor)}
            </button>
          ))}
        </div>
      ) : null}
      {changeMinor === null ? null : (
        <div className="change-row">
          <span>Change</span>
          <strong>{formatMoneyMinor(changeMinor)}</strong>
        </div>
      )}
    </div>
  );
}

export function OrdersCart({
  draft,
  configuration,
  issues,
  busy,
  placing,
  checkoutNotice,
  onMutate,
  onEditLine,
  onEditLineExtras,
  onDecrementLine,
  onIncrementLine,
  onClear,
  onDeliveryPhoneCommit,
  contactSuggestion,
  onConfirmDeliveryContact,
  onPlace,
  onClose,
}: {
  readonly draft: OrderDraft;
  readonly configuration: OperationsConfigurationSnapshot;
  readonly issues: readonly OrderValidationIssue[];
  readonly busy: boolean;
  readonly placing: boolean;
  readonly checkoutNotice?: string | null;
  readonly onMutate: (mutation: DraftMutation) => void;
  readonly onEditLine: (lineId: DraftLineId) => void;
  readonly onEditLineExtras: (lineId: DraftLineId) => void;
  readonly onDecrementLine: (lineId: DraftLineId) => void;
  readonly onIncrementLine: (lineId: DraftLineId) => void;
  readonly onClear: () => void;
  readonly contactSuggestion?: CustomerContact | null;
  readonly onConfirmDeliveryContact?: () => void;
  readonly onDeliveryPhoneCommit: (displayPhone: string) => void;
  readonly onPlace: (expectedSplit?: SplitCheckoutExpectation) => Promise<void>;
  readonly onClose?: () => void;
}) {
  const cartRef = useRef<HTMLElement>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const submitLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const handledFocus = useRef(0);
  const instanceId = useId();
  const controlId = (suffix: string): string => `${instanceId}-${suffix}`;
  const orderTypes = configuration.orderTypes
    .filter((orderType) => orderType.active)
    .sort((left, right) => left.sortOrder - right.sortOrder);
  const selectedOrderType =
    orderTypes.find((orderType) => orderType.id === draft.orderTypeId) ?? null;
  const delivery = selectedOrderType?.behavior === 'DELIVERY';
  const requireCustomerPhone =
    configuration.settings?.values['checkout.requireCustomerPhone'] === true;
  const selectedZone = configuration.deliveryZones.find(
    (zone) => zone.active && zone.id === draft.delivery.zoneId,
  );
  const methods = activePaymentMethods(configuration, delivery ? draft.delivery.zoneId : null);
  const location = draft.delivery.location ?? null;
  const match = location ? selectPosDeliveryZone(configuration.deliveryZones, location) : null;
  const currentMappedZoneNeedsReview =
    match !== null &&
    (draft.delivery.zoneId !== match.id ||
      draft.delivery.configuredFeeMinor !== match.feeMinor ||
      draft.delivery.finalFeeMinor !== match.feeMinor);
  const identity = configuration.settings?.shopIdentity;
  const restaurant =
    identity?.latitude != null && identity.longitude != null
      ? { latitude: identity.latitude, longitude: identity.longitude }
      : null;
  const availableZones = configuration.deliveryZones.filter(
    (z) =>
      z.active &&
      (location ? (match ? z.id === match.id : z.customFeeAllowed === true) : !z.customFeeAllowed),
  );
  useEffect(() => {
    setMapOpen(false);
  }, [draft.checkoutIntentKey, delivery]);
  const itemsSubtotalMinor = useMemo(() => {
    try {
      return addMoney(...draft.lines.map(calculateDraftLineTotal));
    } catch {
      return null;
    }
  }, [draft.lines]);
  const checkoutPolicy = useMemo(() => {
    try {
      return resolveEffectiveCheckoutPolicy(configuration);
    } catch {
      return null;
    }
  }, [configuration]);
  const pricing = useMemo(() => {
    if (checkoutPolicy === null) return null;
    try {
      return calculateCheckoutPricing({
        lines: draft.lines,
        discountMinor: draft.discountMinor,
        deliveryFeeMinor: delivery ? draft.delivery.finalFeeMinor : ZERO_MONEY,
        policy: checkoutPolicy,
      });
    } catch {
      return null;
    }
  }, [checkoutPolicy, delivery, draft.delivery.finalFeeMinor, draft.discountMinor, draft.lines]);

  // Preview complementary amounts locally, commit only finished input.
  const [splitEdit, setSplitEdit] = useState<SplitEdit | null>(null);
  const currentEdit =
    draft.payment.mode === 'SPLIT' && splitEdit?.intent === draft.checkoutIntentKey
      ? splitEdit
      : null;
  const total = pricing?.totalMinor ?? ZERO_MONEY;
  const editAmount =
    currentEdit === null
      ? null
      : currentEdit.raw.trim() === ''
        ? ZERO_MONEY
        : parsePoundsToMinor(currentEdit.raw);
  const invalidSplitInput =
    currentEdit !== null &&
    (editAmount === null || (currentEdit.side === 'B' && editAmount > total));
  const canonicalA = draft.payment.mode === 'SPLIT' ? draft.payment.amountAMinor : ZERO_MONEY;
  const previewA =
    currentEdit !== null && editAmount !== null && !invalidSplitInput
      ? currentEdit.side === 'A'
        ? editAmount
        : subtractMoney(total, editAmount)
      : canonicalA;
  const previewB = previewA <= total ? subtractMoney(total, previewA) : null;
  useEffect(() => {
    if (
      splitEdit &&
      (draft.payment.mode !== 'SPLIT' ||
        splitEdit.intent !== draft.checkoutIntentKey ||
        (splitEdit.committed && !busy && !invalidSplitInput && canonicalA === previewA))
    )
      setSplitEdit(null);
  }, [
    splitEdit,
    draft.payment.mode,
    draft.checkoutIntentKey,
    busy,
    invalidSplitInput,
    canonicalA,
    previewA,
  ]);

  function commitSplitEdit(): void {
    if (!currentEdit || invalidSplitInput) return;
    setSplitEdit({ ...currentEdit, committed: true });
    const amountAMinor = previewA;
    if (canonicalA !== amountAMinor)
      onMutate((current) =>
        current.payment.mode === 'SPLIT' &&
        current.checkoutIntentKey === currentEdit.intent &&
        current.payment.amountAMinor !== amountAMinor
          ? { ...current, payment: { ...current.payment, amountAMinor } }
          : current,
      );
  }

  function splitAmountField(side: 'A' | 'B') {
    const id = controlId(side === 'A' ? 'split-amount-a' : 'split-amount-b');
    const amount = side === 'A' ? previewA : previewB;
    const active = currentEdit?.side === side;
    const invalid = active && invalidSplitInput;
    const raw = active
      ? currentEdit.raw
      : amount === null || (side === 'A' && amount === ZERO_MONEY)
        ? ''
        : moneyMinorInputValue(amount);
    return (
      <div className="money-field">
        <label htmlFor={id}>Amount {side}</label>
        <div className="money-input-wrap">
          <span aria-hidden="true">EGP</span>
          <input
            id={id}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={raw}
            placeholder="0"
            disabled={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${id}-error` : undefined}
            onChange={(event) =>
              setSplitEdit({
                side,
                raw: event.target.value,
                intent: draft.checkoutIntentKey,
                committed: false,
              })
            }
            onBlur={() => {
              if (active) commitSplitEdit();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>
        {invalid && (
          <span className="field-error" id={`${id}-error`} role="alert">
            {editAmount === null
              ? 'Enter a valid amount with up to 2 decimal places.'
              : 'Amount cannot exceed the order total.'}
          </span>
        )}
      </div>
    );
  }
  const showPaymentHint =
    draft.lines.length > 0 &&
    draft.payment.mode === 'NONE' &&
    (pricing === null || pricing.totalMinor > ZERO_MONEY);

  const preparedPayments = useMemo(() => {
    if (pricing === null) return null;
    try {
      return preparePaymentParts(draft.payment, methods, pricing.totalMinor, {
        channel: 'POS',
        deliveryZoneId: delivery ? draft.delivery.zoneId : null,
        paymentMethodZoneRules: configuration.settings?.paymentMethodZoneRules,
      });
    } catch {
      return null;
    }
  }, [
    configuration.settings?.paymentMethodZoneRules,
    delivery,
    draft.delivery.zoneId,
    draft.payment,
    methods,
    pricing,
  ]);

  const totalQuantity = draft.lines.reduce((total, line) => total + line.quantity, 0);
  const discountHasIssue = issues.some((issue) => issue.path === 'discount');
  const [noteExpanded, setNoteExpanded] = useState(draft.orderNote !== null);
  const [discountExpanded, setDiscountExpanded] = useState(
    draft.discountMinor > ZERO_MONEY || discountHasIssue,
  );

  useEffect(() => {
    if (draft.orderNote !== null) setNoteExpanded(true);
  }, [draft.orderNote]);

  useEffect(() => {
    if (draft.discountMinor > ZERO_MONEY || discountHasIssue) {
      setDiscountExpanded(true);
    }
  }, [draft.discountMinor, discountHasIssue]);

  useEffect(() => {
    if (focusRequest === handledFocus.current) return;
    const cart = cartRef.current;
    if (!cart) return;
    const issue = issues[0];
    handledFocus.current = focusRequest;
    if (!issue && !checkoutNotice) return;
    const localField = (suffix: string) => document.getElementById(`${instanceId}-${suffix}`);
    const section = (selector: string) => cart.querySelector<HTMLElement>(selector);
    const firstControl = (selector: string) =>
      section(`${selector} :is(button,input,select,textarea):not(:disabled)`);
    let target: HTMLElement | null = null;
    if (issue?.path === 'payment') {
      const message = issue.message;
      if (/reference/i.test(message)) {
        const references = Array.from(
          cart.querySelectorAll<HTMLInputElement>(
            '.payment-section input[id$="-payment-reference"], .payment-section input[id*="-split-reference-"]',
          ),
        );
        target =
          references.find(
            (input) =>
              !input.disabled && (input.value.trim() === '' || input.value.trim().length > 200),
          ) ?? null;
      } else if (/manual confirmation/i.test(message)) {
        target = section('.payment-section input[type="checkbox"]:not(:checked):not(:disabled)');
      } else if (/cash received/i.test(message)) {
        target = localField('single-cash-received');
      } else if (/methods must be different/i.test(message)) {
        target = localField('split-method-b');
      } else if (draft.payment.mode === 'SPLIT') {
        target = localField('split-amount-a');
      }
      target ??= firstControl('.payment-section');
    } else if (issue?.path.startsWith('delivery.')) {
      target =
        localField(`delivery-${issue.path.slice('delivery.'.length)}`) ??
        firstControl('.delivery-section');
    } else if (issue?.path === 'orderType') {
      target = firstControl('.order-type-section');
    } else if (issue?.path === 'discount') {
      target = localField('discount');
    } else if (issue?.path.startsWith('line:')) {
      const row = Array.from(cart.querySelectorAll<HTMLElement>('[data-checkout-line]')).find(
        (node) => `line:${node.dataset['checkoutLine']}` === issue.path,
      );
      target =
        row?.querySelector<HTMLElement>('.field-error') ??
        row?.querySelector<HTMLElement>('button:not(:disabled)') ??
        null;
    } else if (issue?.path === 'cart') {
      target = firstControl('.cart-lines-section');
    }
    target ??= section('.checkout-notice') ?? section('.section-errors');
    if (target) {
      if (!target.matches('button,input,select,textarea')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }, [focusRequest, issues, checkoutNotice, instanceId, draft.payment.mode]);

  async function submitOrder(): Promise<void> {
    if (submitLock.current || invalidSplitInput) return;
    if (currentEdit) commitSplitEdit();
    submitLock.current = true;
    setSubmitting(true);
    try {
      await onPlace(
        draft.payment.mode === 'SPLIT' && pricing !== null
          ? { amountAMinor: previewA, totalMinor: pricing.totalMinor }
          : undefined,
      );
    } finally {
      submitLock.current = false;
      setSubmitting(false);
      setFocusRequest((request) => request + 1);
    }
  }

  function selectOrderType(orderTypeId: OrderTypeId): void {
    onMutate((current) => ({ ...current, orderTypeId }));
  }

  function selectSingleMethod(method: PaymentMethod): void {
    onMutate((current) =>
      current.payment.mode === 'SINGLE' && current.payment.methodId === method.id
        ? current
        : {
            ...current,
            payment: {
              mode: 'SINGLE',
              methodId: method.id,
              cashReceivedMinor: null,
              reference: null,
              manualConfirmed: false,
            },
          },
    );
  }

  function startSplit(): void {
    const methodA = methods[0];
    const methodB = methods.find((method) => method.id !== methodA?.id);
    if (methodA === undefined || methodB === undefined) return;
    onMutate((current) =>
      current.payment.mode === 'SPLIT'
        ? current
        : {
            ...current,
            payment: {
              mode: 'SPLIT',
              methodAId: methodA.id,
              amountAMinor: ZERO_MONEY,
              methodBId: methodB.id,
              referenceA: null,
              referenceB: null,
              manualConfirmedA: false,
              manualConfirmedB: false,
            },
          },
    );
  }

  const summary = (
    <>
      <dl>
        {!onClose ? (
          <div>
            <dt>Items</dt>
            <dd>{itemsSubtotalMinor === null ? '—' : formatMoneyMinor(itemsSubtotalMinor)}</dd>
          </div>
        ) : null}
        {!onClose || draft.discountMinor !== ZERO_MONEY ? (
          <div>
            <dt>Discount</dt>
            <dd>
              {draft.discountMinor === ZERO_MONEY
                ? formatMoneyMinor(ZERO_MONEY)
                : `− ${formatMoneyMinor(draft.discountMinor)}`}
            </dd>
          </div>
        ) : null}
        {delivery ? (
          <div>
            <dt>Delivery fee</dt>
            <dd>{formatMoneyMinor(draft.delivery.finalFeeMinor)}</dd>
            {selectedZone &&
            !selectedZone.customFeeAllowed &&
            (selectedZone.feeMinor !== draft.delivery.finalFeeMinor ||
              selectedZone.feeMinor !== draft.delivery.configuredFeeMinor) ? (
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                onClick={() => onMutate((current) => applyDeliveryZone(current, selectedZone))}
              >
                Use current zone price · {formatMoneyMinor(selectedZone.feeMinor)}
              </button>
            ) : null}
          </div>
        ) : null}
        {pricing !== null && pricing.serviceChargeMinor > ZERO_MONEY ? (
          <div>
            <dt>Service charge</dt>
            <dd>{formatMoneyMinor(pricing.serviceChargeMinor)}</dd>
          </div>
        ) : null}
        {pricing !== null && pricing.taxMinor > ZERO_MONEY ? (
          <div>
            <dt>Tax</dt>
            <dd>{formatMoneyMinor(pricing.taxMinor)}</dd>
          </div>
        ) : null}
        {!onClose ? (
          <div className="grand-total">
            <dt>Total</dt>
            <dd>{pricing === null ? '—' : formatMoneyMinor(pricing.totalMinor)}</dd>
          </div>
        ) : null}
      </dl>
      {onClose || preparedPayments === null ? null : preparedPayments.some(
          (part) => part.changeMinor !== null && part.changeMinor > ZERO_MONEY,
        ) ? (
        <p className="payment-summary">
          Change:{' '}
          {formatMoneyMinor(
            addMoney(...preparedPayments.map((part) => part.changeMinor ?? ZERO_MONEY)),
          )}
        </p>
      ) : null}
    </>
  );
  const showMobileBreakdown =
    delivery ||
    draft.discountMinor !== ZERO_MONEY ||
    (pricing !== null &&
      (pricing.serviceChargeMinor > ZERO_MONEY || pricing.taxMinor > ZERO_MONEY));

  return (
    <aside ref={cartRef} className="orders-cart" aria-label="Current order">
      <div className={onClose ? 'cart-heading mobile-cart-bar' : 'cart-heading'}>
        {onClose ? (
          <button type="button" className="quiet-action mobile-cart-back" onClick={onClose}>
            Close
          </button>
        ) : null}
        <div>
          <strong className="cart-title">{onClose ? 'Review & pay' : 'Current Order'}</strong>
          <span className="cart-count">
            {totalQuantity === 0
              ? 'Empty'
              : `${totalQuantity} item${totalQuantity === 1 ? '' : 's'}`}
          </span>
        </div>
        <button
          type="button"
          className="quiet-action destructive-text"
          disabled={busy || draft.lines.length === 0}
          onClick={onClear}
        >
          Clear
        </button>
      </div>

      <div className="cart-scroll">
        <section
          className="cart-section cart-lines-section"
          aria-labelledby={controlId('cart-items-title')}
        >
          <div className="section-heading-row">
            <h2 id={controlId('cart-items-title')}>Items</h2>
            <span>{itemsSubtotalMinor === null ? '—' : formatMoneyMinor(itemsSubtotalMinor)}</span>
          </div>
          {draft.lines.length === 0 ? (
            <div className="cart-empty">
              <p>Your order is empty.</p>
              <span>Choose items from the menu.</span>
            </div>
          ) : (
            <div className="cart-lines">
              {draft.lines.map((line) => {
                const lineIssues = issues.filter((issue) => issue.path === `line:${line.id}`);
                const lineTotal = (() => {
                  try {
                    return calculateDraftLineTotal(line);
                  } catch {
                    return null;
                  }
                })();
                return (
                  <article className="cart-line" key={line.id} data-checkout-line={line.id}>
                    <div className="cart-line-top">
                      <div>
                        <strong>{line.productName}</strong>
                        <span>× {line.quantity}</span>
                      </div>
                      <strong>{lineTotal === null ? '—' : formatMoneyMinor(lineTotal)}</strong>
                    </div>
                    {line.modifiers.length > 0 ? (
                      <p className="line-meta">
                        {line.modifiers
                          .map((modifier) => `${modifier.quantity}× ${modifier.label}`)
                          .join(' · ')}
                      </p>
                    ) : null}
                    {line.comboBeverages.length > 0 ? (
                      <p className="line-meta">
                        {line.comboBeverages.map((beverage) => beverage.label).join(' · ')}
                      </p>
                    ) : null}
                    {line.removedIngredients?.map((entry) => (
                      <p className="ingredient-without" key={entry.id}>
                        Without {entry.label}
                      </p>
                    ))}
                    {line.itemNote === null ? null : <p className="line-note">“{line.itemNote}”</p>}
                    {lineIssues.map((issue) => (
                      <p className="field-error" key={issue.code}>
                        {issue.message}
                      </p>
                    ))}
                    <div className="line-actions" aria-label={`${line.productName} actions`}>
                      <div
                        className="line-quantity-stepper"
                        aria-label={`${line.productName} quantity`}
                      >
                        <button
                          type="button"
                          className="quantity-decrement"
                          aria-label={`Decrease ${line.productName} quantity`}
                          disabled={busy}
                          onClick={() => onDecrementLine(line.id)}
                        >
                          −
                        </button>
                        <output aria-label={`${line.productName} quantity`}>{line.quantity}</output>
                        <button
                          type="button"
                          className="quantity-increment"
                          aria-label={`Increase ${line.productName} quantity`}
                          disabled={busy}
                          onClick={() => onIncrementLine(line.id)}
                        >
                          +
                        </button>
                      </div>
                      <button type="button" disabled={busy} onClick={() => onEditLine(line.id)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="line-extra-action"
                        disabled={busy}
                        onClick={() => onEditLineExtras(line.id)}
                      >
                        {line.modifiers.length > 0 ? (
                          <EditPencilIcon data-icon="edit-pencil" />
                        ) : (
                          <PlusCircleIcon data-icon="plus-circle" />
                        )}
                        <span>Extra</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          <SectionIssues issues={issues} paths={['cart']} />
        </section>

        <section
          className="cart-section order-type-section"
          aria-labelledby={controlId('order-type-title')}
        >
          <h2 id={controlId('order-type-title')}>Order type</h2>
          <div className="segmented-control">
            {orderTypes.map((orderType) => (
              <button
                type="button"
                key={orderType.id}
                className={
                  [
                    draft.orderTypeId === orderType.id ? 'selected' : null,
                    orderType.behavior === 'TAKE_AWAY' || orderType.behavior === 'DELIVERY'
                      ? 'cashier-critical-label'
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                disabled={busy}
                onClick={() => selectOrderType(orderType.id)}
              >
                {orderType.name}
              </button>
            ))}
          </div>
          <SectionIssues issues={issues} paths={['orderType']} />
        </section>

        {delivery || requireCustomerPhone ? (
          <section
            className="cart-section delivery-section"
            aria-labelledby={controlId('delivery-title')}
          >
            <h2 id={controlId('delivery-title')}>{delivery ? 'Delivery' : 'Customer'}</h2>
            <DraftTextField
              id={controlId('delivery-phone')}
              label="Contact number"
              value={draft.delivery.displayPhone}
              placeholder="01xxxxxxxxx"
              disabled={busy}
              onCommit={onDeliveryPhoneCommit}
            />
            {delivery ? (
              <>
                {contactSuggestion ? (
                  <div className="field-stack delivery-contact-suggestion">
                    <strong>Previous delivery contact</strong>
                    <span dir="auto">{contactSuggestion.name}</span>
                    <span dir="auto">{contactSuggestion.latestAddress}</span>
                    <span>Confirm these details with the customer before using this contact.</span>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={busy}
                      onClick={onConfirmDeliveryContact}
                    >
                      Use saved contact
                    </button>
                  </div>
                ) : null}
                <DraftTextField
                  id={controlId('delivery-name')}
                  label="Customer name"
                  value={draft.delivery.customerName}
                  disabled={busy}
                  onCommit={(customerName) =>
                    onMutate((current) => ({
                      ...current,
                      delivery: { ...current.delivery, customerName },
                    }))
                  }
                />
                <DraftTextField
                  id={controlId('delivery-address')}
                  label="Full address"
                  value={draft.delivery.address}
                  multiline
                  disabled={busy}
                  onCommit={(address) => onMutate((current) => editPosAddress(current, address))}
                />
                <button
                  type="button"
                  className="secondary-action pos-delivery-map-trigger"
                  disabled={busy}
                  onClick={() => setMapOpen(true)}
                >
                  {location ? 'Edit delivery location' : 'Find address on map'}
                </button>
                {location ? (
                  <p role="status" className={match ? 'pos-map-covered' : 'pos-map-outside'}>
                    {match
                      ? `Location confirmed · ${match.name} · ${formatMoneyMinor(match.feeMinor)}`
                      : 'Out of delivery area'}
                  </p>
                ) : (
                  <p className="pos-custom-fee-note">
                    If the address cannot be located, confirm and choose a known zone manually.
                  </p>
                )}
                {mapOpen && (
                  <PosDeliveryMap
                    zones={configuration.deliveryZones}
                    restaurant={restaurant}
                    initial={location}
                    address={draft.delivery.address}
                    onClose={() => setMapOpen(false)}
                    onConfirm={(point, confirmedAddress) => {
                      onMutate((current) =>
                        confirmPosLocation(
                          current,
                          configuration.deliveryZones,
                          point,
                          confirmedAddress,
                        ),
                      );
                      setMapOpen(false);
                    }}
                  />
                )}
                <label className="field-stack" htmlFor={controlId('delivery-zone')}>
                  <span>{location && !match ? 'Custom delivery' : 'Zone'}</span>
                  <select
                    id={controlId('delivery-zone')}
                    value={draft.delivery.zoneId ?? ''}
                    disabled={busy || Boolean(location && match)}
                    onChange={(event) => {
                      if (!event.target.value) {
                        onMutate((current) => ({
                          ...current,
                          delivery: {
                            ...current.delivery,
                            zoneId: null,
                            zoneLabel: '',
                            configuredFeeMinor: ZERO_MONEY,
                            finalFeeMinor: ZERO_MONEY,
                          },
                        }));
                        return;
                      }
                      const zoneId = parseEntityId<NonNullable<OrderDraft['delivery']['zoneId']>>(
                        event.target.value,
                      );
                      const zone = availableZones.find((candidate) => candidate.id === zoneId);
                      if (zone)
                        onMutate((current) =>
                          zone.customFeeAllowed
                            ? chooseCustomZone(current, configuration.deliveryZones, zone)
                            : chooseManualZone(current, zone),
                        );
                    }}
                  >
                    <option value="">
                      {location && !match ? 'Choose a custom delivery zone' : 'Choose a zone'}
                    </option>
                    {availableZones
                      .slice()
                      .sort((a, b) => a.sortOrder - b.sortOrder)
                      .map((zone) => (
                        <option key={zone.id} value={zone.id}>
                          {zone.name} — {zone.customFeeAllowed ? 'up to ' : ''}
                          {formatMoneyMinor(zone.feeMinor)}
                        </option>
                      ))}
                  </select>
                </label>
                {currentMappedZoneNeedsReview && match ? (
                  <button
                    type="button"
                    className="secondary-action"
                    disabled={busy}
                    onClick={() =>
                      onMutate((current) => {
                        const currentMatch = current.delivery.location
                          ? selectPosDeliveryZone(
                              configuration.deliveryZones,
                              current.delivery.location,
                            )
                          : null;
                        return currentMatch &&
                          currentMatch.id === match.id &&
                          currentMatch.feeMinor === match.feeMinor
                          ? applyDeliveryZone(current, currentMatch)
                          : current;
                      })
                    }
                  >
                    {draft.delivery.zoneId === match.id
                      ? 'Apply updated delivery fee'
                      : 'Apply updated delivery zone'}
                  </button>
                ) : null}
                {location && !match && !availableZones.length ? (
                  <p className="pos-custom-fee-note">
                    No custom delivery zone is enabled. Choose pickup or confirm another address.
                  </p>
                ) : null}
                {selectedZone?.customFeeAllowed && location && !match ? (
                  <>
                    <MoneyInput
                      id={controlId('delivery-custom-fee')}
                      label="Custom delivery fee"
                      value={draft.delivery.finalFeeMinor}
                      disabled={busy}
                      onCommit={(fee) =>
                        onMutate((current) => ({
                          ...current,
                          delivery: { ...current.delivery, finalFeeMinor: fee },
                        }))
                      }
                    />
                    <p className="pos-custom-fee-note">
                      Maximum permitted: {formatMoneyMinor(selectedZone.feeMinor)}
                    </p>
                  </>
                ) : null}
              </>
            ) : null}
            <SectionIssues
              issues={issues}
              paths={[
                'delivery.phone',
                'delivery.name',
                'delivery.zone',
                'delivery.address',
                'delivery.fee',
              ]}
            />
          </section>
        ) : null}

        {draft.lines.length > 0 ? (
          <section
            className="cart-section adjustments-section"
            aria-labelledby={controlId('adjustments-title')}
          >
            <h2 id={controlId('adjustments-title')}>Notes & discount</h2>
            <div className="adjustment-actions">
              <button
                type="button"
                className="adjustment-disclosure"
                aria-expanded={noteExpanded}
                aria-controls={controlId('order-note-editor')}
                disabled={busy}
                onClick={() => setNoteExpanded((expanded) => !expanded)}
              >
                <MessageIcon data-icon="message" />
                <span>{draft.orderNote === null ? 'Add note' : 'Order note'}</span>
                {draft.orderNote === null ? null : <strong>Added</strong>}
              </button>
              <button
                type="button"
                className="adjustment-disclosure"
                aria-expanded={discountExpanded}
                aria-controls={controlId('discount-editor')}
                disabled={busy}
                onClick={() => setDiscountExpanded((expanded) => !expanded)}
              >
                <TagIcon data-icon="tag" />
                <span>
                  {draft.discountMinor === ZERO_MONEY
                    ? 'Add discount'
                    : `Discount · ${formatMoneyMinor(draft.discountMinor)}`}
                </span>
              </button>
            </div>
            {noteExpanded ? (
              <div className="adjustment-editor" id={controlId('order-note-editor')}>
                <DraftTextField
                  id={controlId('order-note')}
                  label="Order note"
                  value={draft.orderNote ?? ''}
                  multiline
                  placeholder="For the whole order"
                  disabled={busy}
                  onCommit={(value) => {
                    const nextNote = value.trim().length === 0 ? null : value;
                    onMutate((current) => ({ ...current, orderNote: nextNote }));
                    if (nextNote === null) setNoteExpanded(false);
                  }}
                />
              </div>
            ) : null}
            {discountExpanded ? (
              <div className="adjustment-editor" id={controlId('discount-editor')}>
                <MoneyInput
                  id={controlId('discount')}
                  label="Discount"
                  value={draft.discountMinor}
                  disabled={busy}
                  onCommit={(discountMinor) => {
                    onMutate((current) => ({ ...current, discountMinor }));
                    if (discountMinor === ZERO_MONEY && !discountHasIssue) {
                      setDiscountExpanded(false);
                    }
                  }}
                />
              </div>
            ) : null}
            <SectionIssues issues={issues} paths={['discount']} />
          </section>
        ) : null}

        {draft.lines.length > 0 ? (
          <section
            className="cart-section payment-section"
            aria-labelledby={controlId('payment-title')}
          >
            <div className="section-heading-row">
              <h2 id={controlId('payment-title')}>Payment</h2>
              {draft.payment.mode === 'SPLIT' ? <span>Split 2 ways</span> : null}
            </div>

            {showPaymentHint ? (
              <p className="checkout-payment-hint" id={controlId('payment-hint')}>
                {methods.length === 0
                  ? 'No payment methods are available for this order.'
                  : 'Choose a payment method before placing the order.'}
              </p>
            ) : null}
            <div className="payment-methods payment-methods-inline">
              {methods.map((method) => (
                <button
                  type="button"
                  key={method.id}
                  className={
                    [
                      draft.payment.mode === 'SINGLE' && draft.payment.methodId === method.id
                        ? 'selected'
                        : null,
                      method.logicType === 'CASH' ||
                      method.displayName.trim().toLowerCase() === 'instapay'
                        ? 'cashier-critical-label'
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  aria-pressed={
                    draft.payment.mode === 'SINGLE' && draft.payment.methodId === method.id
                  }
                  disabled={busy}
                  onClick={() => selectSingleMethod(method)}
                >
                  {method.displayName}
                </button>
              ))}
              {methods.length >= 2 ? (
                <button
                  type="button"
                  className={
                    draft.payment.mode === 'SPLIT'
                      ? 'split-payment-action selected'
                      : 'split-payment-action'
                  }
                  aria-pressed={draft.payment.mode === 'SPLIT'}
                  disabled={busy}
                  onClick={startSplit}
                >
                  Split payment
                </button>
              ) : null}
            </div>
            {draft.payment.mode === 'SINGLE' && pricing !== null ? (
              <>
                {methodById(methods, draft.payment.methodId)?.logicType === 'CASH' ? (
                  <CashEditor
                    idPrefix={controlId('single')}
                    label="Cash received"
                    allocatedMinor={pricing.totalMinor}
                    receivedMinor={draft.payment.cashReceivedMinor}
                    busy={busy}
                    onCommit={(cashReceivedMinor) =>
                      onMutate((current) =>
                        current.payment.mode === 'SINGLE'
                          ? {
                              ...current,
                              payment: { ...current.payment, cashReceivedMinor },
                            }
                          : current,
                      )
                    }
                  />
                ) : null}
                {methodById(methods, draft.payment.methodId)?.requiresReference ? (
                  <DraftTextField
                    id={controlId('single-payment-reference')}
                    label="Payment reference"
                    value={draft.payment.reference ?? ''}
                    disabled={busy}
                    onCommit={(reference) =>
                      onMutate((current) =>
                        current.payment.mode === 'SINGLE'
                          ? { ...current, payment: { ...current.payment, reference } }
                          : current,
                      )
                    }
                  />
                ) : null}
                {methodById(methods, draft.payment.methodId)?.manualConfirmationRequired ? (
                  <label className="payment-confirmation">
                    <input
                      type="checkbox"
                      checked={draft.payment.manualConfirmed ?? false}
                      disabled={busy}
                      onChange={(event) => {
                        const manualConfirmed = event.currentTarget.checked;
                        onMutate((current) =>
                          current.payment.mode === 'SINGLE'
                            ? { ...current, payment: { ...current.payment, manualConfirmed } }
                            : current,
                        );
                      }}
                    />
                    <span>Payment manually confirmed</span>
                  </label>
                ) : null}
              </>
            ) : null}
            {draft.payment.mode === 'SPLIT' && pricing !== null ? (
              <div className="split-editor">
                <div className="split-order-total">
                  <span>Order total</span>
                  <strong>{formatMoneyMinor(pricing.totalMinor)}</strong>
                </div>
                <div className="split-method-block">
                  <label className="field-stack" htmlFor={controlId('split-method-a')}>
                    <span>Method A</span>
                    <select
                      id={controlId('split-method-a')}
                      value={draft.payment.methodAId}
                      disabled={busy}
                      onChange={(event) => {
                        const methodAId = parseEntityId<PaymentMethodId>(event.target.value);
                        onMutate((current) => {
                          if (current.payment.mode !== 'SPLIT') return current;
                          const fallbackB = methods.find((method) => method.id !== methodAId);
                          return {
                            ...current,
                            payment: {
                              ...current.payment,
                              methodAId,
                              methodBId:
                                current.payment.methodBId === methodAId && fallbackB !== undefined
                                  ? fallbackB.id
                                  : current.payment.methodBId,
                              referenceA: null,
                              referenceB: null,
                              manualConfirmedA: false,
                              manualConfirmedB: false,
                            },
                          };
                        });
                      }}
                    >
                      {methods.map((method) => (
                        <option key={method.id} value={method.id}>
                          {method.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  {splitAmountField('A')}
                  {methodById(methods, draft.payment.methodAId)?.requiresReference ? (
                    <DraftTextField
                      id={controlId('split-reference-a')}
                      label="Payment reference A"
                      value={draft.payment.referenceA ?? ''}
                      disabled={busy}
                      onCommit={(referenceA) =>
                        onMutate((current) =>
                          current.payment.mode === 'SPLIT'
                            ? { ...current, payment: { ...current.payment, referenceA } }
                            : current,
                        )
                      }
                    />
                  ) : null}
                  {methodById(methods, draft.payment.methodAId)?.manualConfirmationRequired ? (
                    <label className="payment-confirmation">
                      <input
                        type="checkbox"
                        checked={draft.payment.manualConfirmedA ?? false}
                        disabled={busy}
                        onChange={(event) => {
                          const manualConfirmedA = event.currentTarget.checked;
                          onMutate((current) =>
                            current.payment.mode === 'SPLIT'
                              ? { ...current, payment: { ...current.payment, manualConfirmedA } }
                              : current,
                          );
                        }}
                      />
                      <span>Method A manually confirmed</span>
                    </label>
                  ) : null}
                </div>

                <div className="split-method-block">
                  <label className="field-stack" htmlFor={controlId('split-method-b')}>
                    <span>Method B</span>
                    <select
                      id={controlId('split-method-b')}
                      value={draft.payment.methodBId}
                      disabled={busy}
                      onChange={(event) => {
                        const methodBId = parseEntityId<PaymentMethodId>(event.target.value);
                        onMutate((current) => {
                          if (current.payment.mode !== 'SPLIT') return current;
                          const fallbackA = methods.find((method) => method.id !== methodBId);
                          return {
                            ...current,
                            payment: {
                              ...current.payment,
                              methodBId,
                              methodAId:
                                current.payment.methodAId === methodBId && fallbackA !== undefined
                                  ? fallbackA.id
                                  : current.payment.methodAId,
                              referenceA: null,
                              referenceB: null,
                              manualConfirmedA: false,
                              manualConfirmedB: false,
                            },
                          };
                        });
                      }}
                    >
                      {methods.map((method) => (
                        <option key={method.id} value={method.id}>
                          {method.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  {splitAmountField('B')}
                  <small className="checkout-payment-hint">
                    Edit either amount; the other is calculated automatically.
                  </small>
                  {methodById(methods, draft.payment.methodBId)?.requiresReference ? (
                    <DraftTextField
                      id={controlId('split-reference-b')}
                      label="Payment reference B"
                      value={draft.payment.referenceB ?? ''}
                      disabled={busy}
                      onCommit={(referenceB) =>
                        onMutate((current) =>
                          current.payment.mode === 'SPLIT'
                            ? { ...current, payment: { ...current.payment, referenceB } }
                            : current,
                        )
                      }
                    />
                  ) : null}
                  {methodById(methods, draft.payment.methodBId)?.manualConfirmationRequired ? (
                    <label className="payment-confirmation">
                      <input
                        type="checkbox"
                        checked={draft.payment.manualConfirmedB ?? false}
                        disabled={busy}
                        onChange={(event) => {
                          const manualConfirmedB = event.currentTarget.checked;
                          onMutate((current) =>
                            current.payment.mode === 'SPLIT'
                              ? { ...current, payment: { ...current.payment, manualConfirmedB } }
                              : current,
                          );
                        }}
                      />
                      <span>Method B manually confirmed</span>
                    </label>
                  ) : null}
                </div>

                <div className="split-allocation-status" role="status">
                  <span>
                    {previewA > pricing.totalMinor ? 'Over allocated by' : 'Remaining to allocate'}
                  </span>
                  <strong>
                    {formatMoneyMinor(
                      previewA > pricing.totalMinor
                        ? subtractMoney(previewA, pricing.totalMinor)
                        : ZERO_MONEY,
                    )}
                  </strong>
                </div>
                {pricing.totalMinor > ZERO_MONEY &&
                (previewA === ZERO_MONEY || previewA === pricing.totalMinor) ? (
                  <p className="checkout-payment-hint">Full total is allocated to one method.</p>
                ) : null}
              </div>
            ) : null}

            <SectionIssues issues={issues} paths={['payment']} />
          </section>
        ) : null}
        {onClose && showMobileBreakdown ? (
          <div className="cart-summary-details">{summary}</div>
        ) : null}
        {onClose && checkoutNotice ? (
          <div className="section-errors checkout-notice" role="alert">
            <p>{checkoutNotice}</p>
          </div>
        ) : null}
      </div>

      <div className="cart-totals">
        {!onClose ? summary : null}
        {itemsSubtotalMinor === null ? (
          <p className="section-errors checkout-notice" role="alert">
            Order total could not be calculated. Reduce quantities or remove items before placing
            the order.
          </p>
        ) : null}
        {!onClose && checkoutNotice ? (
          <div className="section-errors checkout-notice" role="alert">
            <p>{checkoutNotice}</p>
          </div>
        ) : null}
        <button
          type="button"
          className="place-order-action"
          aria-label="Place Order"
          aria-describedby={showPaymentHint ? controlId('payment-hint') : undefined}
          aria-description={
            pricing === null ? undefined : `Payable total ${formatMoneyMinor(pricing.totalMinor)}`
          }
          disabled={
            busy ||
            placing ||
            submitting ||
            invalidSplitInput ||
            itemsSubtotalMinor === null ||
            draft.lines.length === 0
          }
          onPointerDown={(event) => {
            if (currentEdit && !invalidSplitInput) event.preventDefault();
          }}
          onClick={() => void submitOrder()}
        >
          <span>{placing || submitting ? 'Saving order…' : 'Place Order'}</span>
          {onClose ? (
            <strong>{pricing === null ? '—' : formatMoneyMinor(pricing.totalMinor)}</strong>
          ) : null}
        </button>
      </div>
    </aside>
  );
}
