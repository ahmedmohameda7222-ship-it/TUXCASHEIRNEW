import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import type { OnlineOrderRequestV1 } from '@tux/order-intake-contracts';
import { useCart } from '@/context/CartContext';
import { useMenu } from '@/context/MenuContext';
import { useCustomerAccount } from '@/account/CustomerAccount';
import { X, Plus, Minus, ShoppingBag, Check } from 'lucide-react';
import { rememberTrackedOrder } from '@/lib/order-tracking';
import './cart-v14.css';
import { WHATSAPP_NUMBER } from '@/lib/constants';
import {
  clearPendingCheckoutAttempt,
  checkoutAttemptIdentityMatches,
  loadPendingCheckoutAttempt,
  persistPendingCheckoutAttempt,
  type PendingCheckoutAttempt,
} from '@/lib/checkout-attempt';
import { configuredOrderShopId, OnlineOrderRejected, submitOnlineOrder } from '@/lib/order-intake';
import {
  calculatePublishedCheckoutEstimate,
  checkoutBlockReason,
  type PublishedPaymentMethodLabel,
} from '@/lib/published-checkout-policy';

type PaymentMethod = PublishedPaymentMethodLabel | '';
type SubmissionStatus = 'idle' | 'submitting' | 'success' | 'error';
type OrderIntent = Omit<OnlineOrderRequestV1, 'idempotencyKey'>;
const CHECKOUT_TIMEOUT_MS = 15_000;
const money = (amount: number) =>
  `EGP ${amount.toLocaleString('en-EG', { maximumFractionDigits: 2 })}`;

export function CartDrawer() {
  const { items, isCartOpen, setIsCartOpen, updateQuantity, removeFromCart, clearCart } = useCart();
  const { extrasByProduct, comboBeveragesByProduct, products, checkoutPolicy } = useMenu();
  const account = useCustomerAccount();
  const [, navigate] = useLocation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submittingRef = useRef(false);
  const nameTouched = useRef(false);
  const phoneTouched = useRef(false);
  const nameAccountSource = useRef<string | null>(null);
  const phoneAccountSource = useRef<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isCartOpen || !dialog) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      document.documentElement.style.overflow = previousOverflow;
      if (previousFocus?.isConnected && previousFocus !== document.body) {
        previousFocus.focus({ preventScroll: true });
      } else {
        // The mobile bag bar unmounts while its sheet is open; restore focus to its replacement.
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLElement>('.v14-cart-sticky button')
            ?.focus({ preventScroll: true }),
        );
      }
    };
  }, [isCartOpen]);

  const [stage, setStage] = useState<'bag' | 'checkout'>('bag');
  const [trackedOrderNumber, setTrackedOrderNumber] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('');
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [submissionStatus, setSubmissionStatus] = useState<SubmissionStatus>('idle');
  const submitting = submissionStatus === 'submitting';
  const [uncertainChanged, setUncertainChanged] = useState(false);
  const [rejectedCode, setRejectedCode] = useState<string | null>(null);
  const [pendingAttempt, setPendingAttempt] = useState<PendingCheckoutAttempt | null>(() =>
    loadPendingCheckoutAttempt(),
  );
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);
  const [orderMode, setOrderMode] = useState<'guest' | 'account'>(() =>
    pendingAttempt?.customerAuthUserId ? 'account' : 'guest',
  );
  const accountReady =
    account.configured &&
    !account.loading &&
    account.verified &&
    account.userId !== null &&
    account.profile !== null;
  const accountCanOpen = account.configured && !account.loading;
  const accountNeedsProfile =
    account.verified && account.userId !== null && account.profile === null;
  const selectedAccountId = orderMode === 'account' && accountReady ? account.userId : null;
  const accountModeUnavailable = orderMode === 'account' && !selectedAccountId;
  const pendingIdentityMismatch =
    pendingAttempt !== null &&
    (accountModeUnavailable || !checkoutAttemptIdentityMatches(pendingAttempt, selectedAccountId));
  useEffect(() => {
    // A provider refresh can be temporarily loading; don't erase contact unless mode/identity actually changed.
    if (orderMode === 'account' && account.loading) return;
    // Never leave an account's autofilled or account-edited contact in a guest/different-account form.
    if (nameAccountSource.current !== null && nameAccountSource.current !== selectedAccountId) {
      nameAccountSource.current = null;
      nameTouched.current = false;
      setCustomerName('');
    }
    if (phoneAccountSource.current !== null && phoneAccountSource.current !== selectedAccountId) {
      phoneAccountSource.current = null;
      phoneTouched.current = false;
      setCustomerPhone('');
    }
    if (selectedAccountId === null || !account.verified || !account.profile) return;
    if (!nameTouched.current) {
      nameAccountSource.current = selectedAccountId;
      setCustomerName(account.profile.name);
    }
    if (!phoneTouched.current) {
      phoneAccountSource.current = selectedAccountId;
      setCustomerPhone(account.profile.contactNumber);
    }
  }, [selectedAccountId, account.loading, account.verified, account.profile, orderMode]);

  // Closing the sheet returns to review, without discarding an uncertain checkout attempt.
  useEffect(() => {
    if (!isCartOpen) setStage('bag');
  }, [isCartOpen]);

  useEffect(() => {
    if (submissionStatus === 'success' && items.length > 0) {
      setSubmissionStatus('idle');
      setTrackedOrderNumber(null);
      setPendingRequestId(null);
      setStage('bag');
      setOrderMode('guest');
    }
  }, [items.length, submissionStatus]);

  const [comboBeverageSelections, setComboBeverageSelections] = useState<Record<string, string>>(
    {},
  );

  const availablePaymentMethods = checkoutPolicy ? checkoutPolicy.paymentMethods : [];

  useEffect(() => {
    if (paymentMethod !== '' && !availablePaymentMethods.includes(paymentMethod)) {
      setPaymentMethod('');
    }
  }, [availablePaymentMethods, paymentMethod]);

  const canonicalUnitPrice = (item: (typeof items)[number]): number | null => {
    const productId = item.baseProductId ?? item.id;
    const currentProduct = products.find((product) => product.id === productId);
    if (currentProduct === undefined || !currentProduct.is_active) return null;

    let currentPrice = currentProduct.price;
    const availableExtras = extrasByProduct[productId] ?? [];
    for (const selectedExtra of item.extras ?? []) {
      const currentExtra = availableExtras.find((extra) => extra.id === selectedExtra.id);
      if (currentExtra === undefined) return null;
      currentPrice += currentExtra.price;
    }
    return currentPrice;
  };

  const hasUnpriceableCartItem = items.some((item) => canonicalUnitPrice(item) === null);
  const canonicalCartTotal = items.reduce((total, item) => {
    const unitPrice = canonicalUnitPrice(item);
    return total + (unitPrice ?? 0) * item.quantity;
  }, 0);
  const checkoutPolicyBlock = checkoutPolicy
    ? checkoutBlockReason(checkoutPolicy, canonicalCartTotal)
    : 'unavailable';
  const checkoutEstimate = checkoutPolicy
    ? calculatePublishedCheckoutEstimate(checkoutPolicy, canonicalCartTotal)
    : null;
  const hasAllowedPickup =
    checkoutPolicy?.available === true && checkoutPolicy.orderTypes.includes('Pick up');
  const hasAllowedPaymentMethod =
    paymentMethod !== '' && availablePaymentMethods.includes(paymentMethod);
  const phoneRequiredForCheckout = checkoutPolicy?.requireCustomerPhone ?? false;
  const displayedCheckoutTotal = checkoutEstimate
    ? checkoutEstimate.totalMinor / 100
    : canonicalCartTotal;
  const displayTotal = money(displayedCheckoutTotal);
  const isCustomerNameMissing = !customerName.trim();

  const isCheckoutDisabled =
    checkoutPolicyBlock !== null ||
    submissionStatus === 'submitting' ||
    items.length === 0 ||
    hasUnpriceableCartItem ||
    accountModeUnavailable ||
    pendingIdentityMismatch ||
    isCustomerNameMissing ||
    !hasAllowedPickup ||
    !hasAllowedPaymentMethod ||
    (phoneRequiredForCheckout && !customerPhone.trim());

  const handleStartOrdering = () => {
    setSubmissionStatus('idle');
    setPendingRequestId(null);
    setTrackedOrderNumber(null);
    setStage('bag');
    setOrderMode('guest');
    setIsCartOpen(false);
    navigate('/order-now');
  };

  const buildOrderIntent = (): OrderIntent => {
    if (!hasAllowedPickup || !hasAllowedPaymentMethod) {
      throw new Error('order_intent_incomplete');
    }

    const paymentPreference =
      paymentMethod === 'Cash' ? 'CASH' : paymentMethod === 'InstaPay' ? 'INSTAPAY' : 'MIXED';

    return {
      schemaVersion: 1,
      shopId: configuredOrderShopId(),
      customer: {
        name: customerName.trim(),
        phone: phoneRequiredForCheckout ? customerPhone.trim() : null,
        address: null,
      },
      fulfillmentPreference: 'PICKUP',
      paymentPreference,
      items: items.map((item) => ({
        productId: item.baseProductId ?? item.id,
        quantity: item.quantity,
        addonProductIds: item.extras?.map((extra) => extra.id) ?? [],
        modifierSelections: [],
        comboBeverageProductId: comboBeverageSelections[item.id] ?? null,
        note: null,
      })),
      orderNote: null,
    };
  };

  const handleCheckout = async () => {
    if (items.length === 0 || submittingRef.current) return;
    if (pendingIdentityMismatch || accountModeUnavailable) return;
    if (!checkoutPolicy || checkoutPolicyBlock === 'unavailable') {
      alert('Online ordering is temporarily unavailable.');
      return;
    }
    if (checkoutPolicyBlock === 'minimum_order') {
      alert(`Minimum order is ${checkoutPolicy.minimumOrderMinor / 100} EGP.`);
      return;
    }
    if (!customerName.trim()) {
      alert('Please enter your name.');
      return;
    }
    if (!hasAllowedPickup) {
      alert('Pickup ordering is temporarily unavailable.');
      return;
    }
    if (phoneRequiredForCheckout && !customerPhone.trim()) {
      alert('Please enter your phone number.');
      return;
    }
    if (!hasAllowedPaymentMethod) {
      alert('Please select a payment method.');
      return;
    }
    if (hasUnpriceableCartItem) {
      alert(
        'A product or extra in your cart is no longer available. Please remove it and choose it again.',
      );
      return;
    }
    const unavailablePersistedCombo = items.some((item) => {
      const productId = item.baseProductId ?? item.id;
      const currentProduct = products.find((product) => product.id === productId);
      const options = comboBeveragesByProduct[productId] ?? [];
      return (
        currentProduct?.is_combo === true && (!currentProduct.is_active || options.length === 0)
      );
    });
    if (unavailablePersistedCombo) {
      alert('A combo in your cart is no longer available. Please remove it and choose it again.');
      return;
    }
    const comboSelectionMissing = items.some((item) => {
      const productId = item.baseProductId ?? item.id;
      const currentProduct = products.find((product) => product.id === productId);
      const options = comboBeveragesByProduct[productId] ?? [];
      const selected = comboBeverageSelections[item.id];
      return (
        currentProduct?.is_combo === true &&
        (selected === undefined || !options.some((option) => option.id === selected))
      );
    });
    if (comboSelectionMissing) {
      alert('Please select a beverage for every combo.');
      return;
    }

    try {
      const intent = buildOrderIntent();
      const fingerprint = JSON.stringify(intent);
      if (
        pendingAttempt &&
        (pendingAttempt.fingerprint !== fingerprint ||
          !checkoutAttemptIdentityMatches(pendingAttempt, selectedAccountId))
      ) {
        setUncertainChanged(true);
        return;
      }
      setUncertainChanged(false);
      setRejectedCode(null);
      const attempt =
        pendingAttempt?.fingerprint === fingerprint
          ? pendingAttempt
          : {
              fingerprint,
              idempotencyKey: crypto.randomUUID(),
              customerAuthUserId: selectedAccountId,
            };

      submittingRef.current = true;
      setSubmissionStatus('submitting');
      headingRef.current?.focus({ preventScroll: true });
      let accessToken: string | undefined;
      // Account mode is intentional. Guest mode never sends an account bearer, even if signed in.
      if (selectedAccountId !== null) {
        try {
          accessToken = await account.getVerifiedAccessToken(selectedAccountId);
          if (!accessToken) throw new Error('customer_auth_unavailable');
        } catch {
          setRejectedCode('customer_auth_unavailable');
          setSubmissionStatus('error');
          return;
        }
      }
      persistPendingCheckoutAttempt(attempt);
      if (attempt !== pendingAttempt) setPendingAttempt(attempt);
      const abort = new AbortController();
      const timeout = window.setTimeout(() => abort.abort(), CHECKOUT_TIMEOUT_MS);
      const response = await submitOnlineOrder(
        { ...intent, idempotencyKey: attempt.idempotencyKey },
        abort.signal,
        accessToken,
      ).finally(() => window.clearTimeout(timeout));

      setPendingRequestId(response.requestId);
      if (response.orderNumber && response.trackingToken) {
        // A confirmed order remains confirmed even if local tracking storage is blocked.
        try {
          rememberTrackedOrder({
            orderNumber: response.orderNumber,
            trackingToken: response.trackingToken,
          });
        } catch {
          // The order number stays visible for manual verification with TUX.
        }
        setTrackedOrderNumber(response.orderNumber);
      } else {
        setTrackedOrderNumber(null);
      }
      setSubmissionStatus('success');
      clearCart();
      clearPendingCheckoutAttempt();
      setPendingAttempt(null);
    } catch (error) {
      if (error instanceof OnlineOrderRejected) {
        clearPendingCheckoutAttempt();
        setPendingAttempt(null);
        setRejectedCode(error.code);
      }
      setSubmissionStatus('error');
    } finally {
      submittingRef.current = false;
    }
  };

  const handleClearCart = () => {
    if (submittingRef.current) return;
    if (
      pendingAttempt &&
      !window.confirm(
        'The previous order may already have reached TUX. Only clear this attempt if you have verified its status with TUX. Clear anyway?',
      )
    )
      return;
    setUncertainChanged(false);
    clearCart();
    clearPendingCheckoutAttempt();
    setPendingAttempt(null);
    setSubmissionStatus('idle');
    setPendingRequestId(null);
    setTrackedOrderNumber(null);
    setStage('bag');
    setOrderMode('guest');
  };

  const handleWhatsAppContinuation = () => {
    if (!pendingRequestId) return;
    const message = encodeURIComponent(
      `Hello TUX Burger, I placed online order ${trackedOrderNumber ?? pendingRequestId} and would like to continue on WhatsApp.`,
    );
    window.open(
      `https://wa.me/${WHATSAPP_NUMBER}?text=${message}`,
      '_blank',
      'noopener,noreferrer',
    );
  };

  if (!isCartOpen) return null;

  const reviewing = stage === 'bag' && submissionStatus !== 'success';
  const checkoutBlocked =
    checkoutPolicyBlock !== null ||
    !hasAllowedPickup ||
    hasUnpriceableCartItem ||
    availablePaymentMethods.length === 0;
  const openCheckout = () => {
    if (checkoutBlocked || items.length === 0) return;
    setStage('checkout');
    // Avoid shifting scroll position on a mobile sheet when its geometry changes.
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  };
  const alerts = (
    <>
      {checkoutPolicyBlock === 'unavailable' && (
        <p role="alert" className="v14-cart-alert">
          Online ordering is temporarily unavailable.
        </p>
      )}
      {checkoutPolicyBlock === 'minimum_order' && checkoutPolicy && (
        <p role="alert" className="v14-cart-alert">
          Minimum order is {money(checkoutPolicy.minimumOrderMinor / 100)}.
        </p>
      )}
      {checkoutPolicy?.available && availablePaymentMethods.length === 0 && (
        <p role="alert" className="v14-cart-alert">
          No pickup payment method is currently available.
        </p>
      )}
      {hasUnpriceableCartItem && (
        <p role="alert" className="v14-cart-alert">
          A product or extra in your cart is no longer available. Remove it and choose it again
          before checkout.
        </p>
      )}
      {pendingIdentityMismatch && (
        <p role="alert" className="v14-cart-alert">
          Your previous order may already have reached TUX. Restore the original checkout mode and
          account before retrying. Do not start a new order until its status is verified.
        </p>
      )}
      {accountModeUnavailable && !pendingIdentityMismatch && (
        <p role="alert" className="v14-cart-alert">
          Sign in and complete your verified account profile before placing an account order, or
          continue as guest.
        </p>
      )}
      {uncertainChanged && (
        <p role="alert" className="v14-cart-alert">
          Your previous request may already have reached TUX. Restore your original order details
          and retry, or verify its status with TUX before clearing and creating a new order.
        </p>
      )}
      {submissionStatus === 'error' && !uncertainChanged && (
        <p role="alert" className="v14-cart-alert">
          {rejectedCode === 'customer_auth_unavailable'
            ? 'Sign in again using the account you selected. No new order was sent.'
            : rejectedCode === 'invalid_phone'
              ? 'The phone number was rejected. Please correct it and try again.'
              : rejectedCode === 'request_resolved'
                ? 'This request was already resolved by TUX. Verify the result with TUX before ordering again.'
                : rejectedCode
                  ? 'TUX could not accept this order. Check your details and try again.'
                  : 'We could not place your order or confirm its receipt. Your cart is saved. Retry without changing the order to avoid a duplicate request.'}
        </p>
      )}
    </>
  );
  const totals = (label: 'Subtotal' | 'Total') => (
    <>
      {checkoutEstimate &&
        (checkoutEstimate.serviceChargeMinor > 0 || checkoutEstimate.taxMinor > 0) && (
          <div className="v14-cart-costs">
            <div>
              <span>Items</span>
              <span>{money(checkoutEstimate.itemsSubtotalMinor / 100)}</span>
            </div>
            {checkoutEstimate.serviceChargeMinor > 0 && (
              <div>
                <span>Service charge</span>
                <span>{money(checkoutEstimate.serviceChargeMinor / 100)}</span>
              </div>
            )}
            {checkoutEstimate.taxMinor > 0 && (
              <div>
                <span>Tax/VAT</span>
                <span>{money(checkoutEstimate.taxMinor / 100)}</span>
              </div>
            )}
          </div>
        )}
      <div className="v14-cart-total">
        <strong>{label}</strong>
        <strong>{hasUnpriceableCartItem ? 'Price unavailable' : displayTotal}</strong>
      </div>
    </>
  );

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="cart-drawer-heading"
      aria-modal="true"
      className={`v14-cart-dialog ${reviewing ? 'v14-cart-bag' : 'v14-cart-checkout'}`}
      onCancel={(event) => {
        event.preventDefault();
        if (!submittingRef.current) setIsCartOpen(false);
      }}
      onClick={(event) => {
        if (submittingRef.current || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          setIsCartOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        if (submittingRef.current) {
          event.preventDefault();
          return;
        }
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
          ),
        ).filter((control) => control.getClientRects().length > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first && last) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last && first) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="v14-cart-head">
        <h2 ref={headingRef} tabIndex={-1} id="cart-drawer-heading">
          {submissionStatus === 'success' ? 'Order received' : reviewing ? 'Your bag' : 'Checkout'}
        </h2>
        <button
          ref={closeRef}
          type="button"
          className="v14-cart-icon"
          aria-label="Close cart"
          disabled={submitting}
          onClick={() => {
            if (!submittingRef.current) setIsCartOpen(false);
          }}
        >
          <X size={20} />
        </button>
      </div>
      <div className="v14-cart-body">
        {submissionStatus === 'success' ? (
          <section className="v14-cart-confirmation">
            <div className="v14-cart-confirm-icon">
              <Check size={28} />
            </div>
            <h3>Order submitted</h3>
            {trackedOrderNumber ? (
              <strong className="v14-cart-order-number">{trackedOrderNumber}</strong>
            ) : (
              pendingRequestId && <p className="v14-cart-reference">Request: {pendingRequestId}</p>
            )}
            <p>
              Your order is pending confirmation. TUX will confirm the final order details before it
              is processed.
            </p>
            {trackedOrderNumber && (
              <button
                type="button"
                className="v14-cart-primary"
                onClick={() => {
                  setIsCartOpen(false);
                  navigate('/track-order');
                }}
              >
                Track your order
              </button>
            )}
            <button type="button" className="v14-cart-outline" onClick={handleWhatsAppContinuation}>
              Continue on WhatsApp
            </button>
            <button type="button" className="v14-cart-text" onClick={handleStartOrdering}>
              Start another order
            </button>
          </section>
        ) : items.length === 0 ? (
          <section className="v14-cart-empty">
            <ShoppingBag size={36} strokeWidth={1.5} />
            <strong>Your bag is empty.</strong>
            <p>Find something delicious on the menu.</p>
            <button className="v14-cart-primary" onClick={handleStartOrdering}>
              Explore our menu
            </button>
          </section>
        ) : reviewing ? (
          <>
            <div className="v14-cart-lines">
              {items.map((item) => {
                const unitPrice = canonicalUnitPrice(item);
                const beverageOptions =
                  comboBeveragesByProduct[item.baseProductId ?? item.id] ?? [];
                return (
                  <article key={item.id} className="v14-cart-line">
                    <div className="v14-cart-line-main">
                      <div className="v14-cart-line-description">
                        <h3>{item.baseProductName || item.name}</h3>
                        {item.extras && item.extras.length > 0 && (
                          <p>Extras: {item.extras.map((extra) => extra.name).join(', ')}</p>
                        )}
                      </div>
                      <strong>
                        {unitPrice === null
                          ? 'Price unavailable'
                          : money(unitPrice * item.quantity)}
                      </strong>
                    </div>
                    {beverageOptions.length > 0 && (
                      <label className="v14-cart-field">
                        Combo beverage
                        <select
                          aria-label={`${item.baseProductName || item.name} beverage`}
                          disabled={submitting}
                          value={comboBeverageSelections[item.id] ?? ''}
                          onChange={(event) =>
                            setComboBeverageSelections((current) => ({
                              ...current,
                              [item.id]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Select beverage</option>
                          {beverageOptions.map((beverage) => (
                            <option key={beverage.id} value={beverage.id}>
                              {beverage.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div className="v14-cart-line-actions">
                      <div className="v14-cart-stepper">
                        <button
                          aria-label={`Decrease quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting}
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                        >
                          <Minus size={16} />
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          aria-label={`Increase quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting}
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                      <button
                        aria-label={`Remove ${item.baseProductName || item.name}`}
                        disabled={submitting}
                        onClick={() => removeFromCart(item.id)}
                        className="v14-cart-text v14-cart-remove"
                      >
                        Remove
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            {totals(
              checkoutEstimate &&
                (checkoutEstimate.serviceChargeMinor > 0 || checkoutEstimate.taxMinor > 0)
                ? 'Total'
                : 'Subtotal',
            )}
            <p className="v14-cart-note">Pickup only. Pay when you collect.</p>
            {alerts}
            <button
              onClick={handleClearCart}
              disabled={submitting}
              className="v14-cart-text v14-cart-clear"
            >
              Clear cart
            </button>
          </>
        ) : (
          <div className="v14-cart-form">
            <section aria-labelledby="checkout-guest-title">
              <h3 id="checkout-guest-title">How would you like to order?</h3>
              <div className={`v14-cart-options ${!accountCanOpen ? 'v14-cart-guest' : ''}`}>
                <button
                  type="button"
                  disabled={submitting}
                  aria-pressed={orderMode === 'guest'}
                  className={`v14-cart-option ${orderMode === 'guest' ? 'v14-cart-selected' : ''}`}
                  onClick={() => setOrderMode('guest')}
                >
                  Continue as guest<small>No account needed</small>
                </button>
                {accountReady ? (
                  <button
                    type="button"
                    disabled={submitting}
                    aria-pressed={orderMode === 'account'}
                    className={`v14-cart-option ${orderMode === 'account' ? 'v14-cart-selected' : ''}`}
                    onClick={() => setOrderMode('account')}
                  >
                    Use my account<small>Save order history</small>
                  </button>
                ) : (
                  accountCanOpen && (
                    <button
                      type="button"
                      disabled={submitting}
                      className="v14-cart-option"
                      onClick={() => {
                        setIsCartOpen(false);
                        navigate('/account');
                      }}
                    >
                      {accountNeedsProfile ? 'Complete account' : 'Sign in / create account'}
                      <small>Verified account required</small>
                    </button>
                  )
                )}
              </div>
            </section>
            <section aria-labelledby="checkout-contact-title">
              <h3 id="checkout-contact-title">Contact details</h3>
              <label className="v14-cart-field" htmlFor="checkout-customer-name">
                Your name
              </label>
              <input
                id="checkout-customer-name"
                type="text"
                autoComplete="name"
                disabled={submitting}
                value={customerName}
                onChange={(event) => {
                  nameTouched.current = true;
                  nameAccountSource.current = selectedAccountId;
                  setCustomerName(event.target.value);
                }}
                placeholder="Full name"
                aria-required="true"
              />
              {phoneRequiredForCheckout && (
                <>
                  <label className="v14-cart-field" htmlFor="checkout-customer-phone">
                    Contact number
                  </label>
                  <input
                    id="checkout-customer-phone"
                    type="tel"
                    autoComplete="tel"
                    disabled={submitting}
                    value={customerPhone}
                    onChange={(event) => {
                      phoneTouched.current = true;
                      phoneAccountSource.current = selectedAccountId;
                      setCustomerPhone(event.target.value);
                    }}
                    placeholder="01XXXXXXXXX"
                    aria-required="true"
                  />
                  <p className="v14-cart-hint">So TUX can contact you about your order.</p>
                </>
              )}
            </section>
            <section aria-labelledby="checkout-collection-title">
              <h3 id="checkout-collection-title">Collection</h3>
              <div className="v14-cart-options">
                <button
                  type="button"
                  disabled={!hasAllowedPickup || submitting}
                  aria-pressed={hasAllowedPickup}
                  className={`v14-cart-option ${hasAllowedPickup ? 'v14-cart-selected' : ''}`}
                >
                  ✓ Pickup
                </button>
                <button
                  type="button"
                  disabled
                  aria-label="Delivery – Currently unavailable"
                  className="v14-cart-option v14-cart-option-disabled"
                >
                  Delivery<small>Unavailable</small>
                </button>
              </div>
            </section>
            <section aria-labelledby="checkout-payment-title">
              <h3 id="checkout-payment-title">Payment at pickup</h3>
              <div className="v14-cart-options v14-cart-payment-options">
                {availablePaymentMethods.map((method) => (
                  <button
                    key={method}
                    type="button"
                    disabled={submitting}
                    aria-pressed={paymentMethod === method}
                    onClick={() => setPaymentMethod(method)}
                    className={`v14-cart-option ${paymentMethod === method ? 'v14-cart-selected' : ''}`}
                  >
                    {method === 'Mixed Payment' ? 'Split payment' : method}
                  </button>
                ))}
              </div>
            </section>
            {alerts}
            {totals('Total')}
          </div>
        )}
      </div>
      {items.length > 0 && submissionStatus !== 'success' && (
        <div className="v14-cart-footer">
          {submitting && (
            <p role="status" className="v14-cart-sending">
              Sending your order. Please wait up to 15 seconds.
            </p>
          )}
          {reviewing ? (
            <button className="v14-cart-primary" onClick={openCheckout} disabled={checkoutBlocked}>
              Checkout · {displayTotal}
            </button>
          ) : (
            <div className="v14-cart-footer-actions">
              <button
                type="button"
                className="v14-cart-outline"
                disabled={submitting}
                onClick={() => setStage('bag')}
              >
                Back
              </button>
              <button
                className="v14-cart-primary"
                onClick={() => void handleCheckout()}
                disabled={isCheckoutDisabled}
              >
                {submitting ? 'Placing order…' : `Place order · ${displayTotal}`}
              </button>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
