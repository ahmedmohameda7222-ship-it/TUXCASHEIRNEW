import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import type { OnlineOrderRequestV1 } from '@tux/order-intake-contracts';
import { useCart } from '@/context/CartContext';
import { useMenu } from '@/context/MenuContext';
import { X, Plus, Minus, Trash2, ShoppingBag } from 'lucide-react';
import { WHATSAPP_NUMBER } from '@/lib/constants';
import {
  clearPendingCheckoutAttempt,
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

export function CartDrawer() {
  const { items, isCartOpen, setIsCartOpen, updateQuantity, removeFromCart, clearCart } = useCart();
  const { extrasByProduct, comboBeveragesByProduct, products, checkoutPolicy } = useMenu();
  const [, navigate] = useLocation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submittingRef = useRef(false);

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
      previousFocus?.focus({ preventScroll: true });
    };
  }, [isCartOpen]);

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
    ? (checkoutEstimate.totalMinor / 100).toFixed(2)
    : canonicalCartTotal.toFixed(2);
  const displayTotal = displayedCheckoutTotal + ' EGP';
  const isCustomerNameMissing = !customerName.trim();

  const isCheckoutDisabled =
    checkoutPolicyBlock !== null ||
    submissionStatus === 'submitting' ||
    items.length === 0 ||
    hasUnpriceableCartItem ||
    isCustomerNameMissing ||
    !hasAllowedPickup ||
    !hasAllowedPaymentMethod ||
    (phoneRequiredForCheckout && !customerPhone.trim());

  const handleStartOrdering = () => {
    setSubmissionStatus('idle');
    setPendingRequestId(null);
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
      if (pendingAttempt && pendingAttempt.fingerprint !== fingerprint) {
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
            };

      persistPendingCheckoutAttempt(attempt);
      if (attempt !== pendingAttempt) {
        setPendingAttempt(attempt);
      }

      submittingRef.current = true;
      setSubmissionStatus('submitting');
      headingRef.current?.focus({ preventScroll: true });
      const abort = new AbortController();
      const timeout = window.setTimeout(() => abort.abort(), CHECKOUT_TIMEOUT_MS);
      const response = await submitOnlineOrder(
        { ...intent, idempotencyKey: attempt.idempotencyKey },
        abort.signal,
      ).finally(() => window.clearTimeout(timeout));

      setPendingRequestId(response.requestId);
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
  };

  const handleWhatsAppContinuation = () => {
    if (!pendingRequestId) return;
    const message = encodeURIComponent(
      `Hello TUX Burger, I placed online order request ${pendingRequestId} and would like to continue on WhatsApp.`,
    );
    window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${message}`, '_blank');
  };

  if (!isCartOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="cart-drawer-heading"
      aria-modal="true"
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-md bg-[#111] shadow-2xl flex flex-col border-l border-white/10 sm:rounded-l-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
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
      <div className="flex items-center justify-between p-4 border-b border-white/10">
        <h2
          ref={headingRef}
          tabIndex={-1}
          id="cart-drawer-heading"
          className="text-xl font-bold text-white flex items-center gap-2"
        >
          <ShoppingBag className="w-5 h-5 text-[#D4AF37]" />
          Your Cart
        </h2>
        <button
          ref={closeRef}
          aria-label="Close cart"
          disabled={submitting}
          onClick={() => {
            if (!submittingRef.current) setIsCartOpen(false);
          }}
          className="min-w-11 min-h-11 flex items-center justify-center p-2 text-gray-400 hover:text-white rounded-full hover:bg-white/10 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 no-scrollbar">
        {submissionStatus === 'success' ? (
          <div className="h-full flex flex-col items-center justify-center text-center space-y-4 px-4">
            <div className="w-16 h-16 rounded-full bg-[#D4AF37]/15 flex items-center justify-center">
              <ShoppingBag className="w-8 h-8 text-[#D4AF37]" />
            </div>
            <div>
              <h3 className="text-2xl font-black text-white">Order received</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-300">
                Your order is pending confirmation. TUX will confirm the final order details before
                it is processed.
              </p>
            </div>
            {pendingRequestId && (
              <p className="text-xs text-gray-500 break-all">Request: {pendingRequestId}</p>
            )}
            <button
              type="button"
              onClick={handleWhatsAppContinuation}
              className="w-full rounded-xl bg-[#25D366] px-4 py-3 font-bold text-black hover:bg-[#1EBE5D] transition-colors"
            >
              Continue on WhatsApp
            </button>
            <button
              type="button"
              onClick={handleStartOrdering}
              className="text-[#D4AF37] hover:underline"
            >
              Start another order
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-gray-400 space-y-4">
            <ShoppingBag className="w-16 h-16 opacity-20" />
            <p>Your cart is empty.</p>
            <button onClick={handleStartOrdering} className="text-[#D4AF37] hover:underline">
              Start Ordering
            </button>
          </div>
        ) : (
          <>
            {items.map((item) => {
              const unitPrice = canonicalUnitPrice(item);
              return (
                <div
                  key={item.id}
                  className="flex gap-4 bg-black/40 p-3 rounded-xl border border-white/5"
                >
                  <div className="w-16 h-16 bg-black rounded-lg flex items-center justify-center flex-shrink-0">
                    {item.image_url ? (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="w-full h-full object-contain p-1"
                      />
                    ) : (
                      <ShoppingBag className="w-6 h-6 text-gray-600" />
                    )}
                  </div>
                  <div className="flex-1 flex flex-col justify-between">
                    <div className="flex justify-between items-start gap-3">
                      <div>
                        <h4 className="text-white font-semibold text-sm line-clamp-2">
                          {item.baseProductName || item.name}
                        </h4>
                        {(comboBeveragesByProduct[item.baseProductId ?? item.id] ?? []).length >
                          0 && (
                          <label className="mt-2 block text-xs text-gray-300">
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
                              className="mt-1 w-full rounded-lg border border-white/20 bg-black px-2 py-1 text-xs text-white"
                            >
                              <option value="">Select beverage</option>
                              {(comboBeveragesByProduct[item.baseProductId ?? item.id] ?? []).map(
                                (beverage) => (
                                  <option key={beverage.id} value={beverage.id}>
                                    {beverage.name}
                                  </option>
                                ),
                              )}
                            </select>
                          </label>
                        )}
                        {item.extras && item.extras.length > 0 && (
                          <p className="mt-1 text-xs leading-relaxed text-gray-400">
                            Extras:{' '}
                            <span className="text-[#D4AF37]">
                              {item.extras.map((extra) => extra.name).join(', ')}
                            </span>
                          </p>
                        )}
                      </div>
                      <button
                        aria-label={`Remove ${item.baseProductName || item.name}`}
                        disabled={submitting}
                        onClick={() => removeFromCart(item.id)}
                        className="min-w-11 min-h-11 flex items-center justify-center text-gray-400 hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex justify-between items-center mt-2">
                      <p className="text-[#D4AF37] font-bold text-sm">
                        {unitPrice === null
                          ? 'Price unavailable'
                          : `${unitPrice * item.quantity} EGP`}
                      </p>
                      <div className="flex items-center gap-2 bg-white/10 rounded-full px-1 py-1">
                        <button
                          aria-label={`Decrease quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting}
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="w-9 h-9 rounded-full bg-black flex items-center justify-center text-white"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="text-white text-xs font-bold w-4 text-center">
                          {item.quantity}
                        </span>
                        <button
                          aria-label={`Increase quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting}
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          className="w-9 h-9 rounded-full bg-black flex items-center justify-center text-white"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {items.length > 0 && submissionStatus !== 'success' && (
        <div className="p-4 border-t border-white/10 bg-black/50 space-y-4 overflow-y-auto max-h-[55vh] no-scrollbar">
          <div className="space-y-1">
            <label htmlFor="checkout-customer-name" className="text-sm text-gray-400 font-semibold">
              Your Name <span className="text-red-400">*</span>
            </label>
            <input
              id="checkout-customer-name"
              type="text"
              disabled={submitting}
              value={customerName}
              onChange={(event) => setCustomerName(event.target.value)}
              placeholder="e.g. Ahmed"
              aria-required="true"
              className="w-full bg-black border border-white/20 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-[#D4AF37]"
            />
            {isCustomerNameMissing && (
              <p className="text-xs font-semibold text-red-400">Name is required.</p>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-sm text-gray-400 font-semibold">Order Type</label>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!hasAllowedPickup || submissionStatus === 'submitting'}
                aria-pressed={hasAllowedPickup}
                className="flex-1 min-h-11 rounded-lg px-2 py-2 text-sm font-bold bg-[#D4AF37] text-black disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed"
              >
                Pick up
              </button>
              <button
                type="button"
                disabled
                aria-label="Delivery – Currently unavailable"
                className="flex-1 min-h-11 rounded-lg px-2 py-2 text-sm font-bold bg-white/5 text-gray-300 border border-white/10 cursor-not-allowed"
              >
                <span className="block">Delivery</span>
                <span className="block text-xs font-medium text-gray-400">
                  Currently unavailable
                </span>
              </button>
            </div>
          </div>

          {phoneRequiredForCheckout && (
            <div className="space-y-1">
              <label
                htmlFor="checkout-customer-phone"
                className="text-sm text-gray-400 font-semibold"
              >
                Phone Number <span className="text-red-400">*</span>
              </label>
              <input
                id="checkout-customer-phone"
                type="tel"
                disabled={submitting}
                value={customerPhone}
                onChange={(event) => setCustomerPhone(event.target.value)}
                placeholder="e.g. 01001234567"
                aria-required="true"
                className="w-full bg-black border border-white/20 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-[#D4AF37]"
              />
            </div>
          )}

          <div className="space-y-2">
            <label className="text-sm text-gray-400 font-semibold">Payment Method</label>
            <div className="flex gap-2">
              {availablePaymentMethods.map((method) => (
                <button
                  key={method}
                  type="button"
                  disabled={submitting}
                  aria-pressed={paymentMethod === method}
                  onClick={() => setPaymentMethod(method)}
                  className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${
                    paymentMethod === method
                      ? 'bg-[#D4AF37] text-black'
                      : 'bg-white/10 text-white border border-white/5 hover:bg-white/20'
                  }`}
                >
                  {method}
                </button>
              ))}
            </div>
          </div>

          {checkoutPolicyBlock === 'unavailable' && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300"
            >
              Online ordering is temporarily unavailable.
            </div>
          )}

          {checkoutPolicyBlock === 'minimum_order' && checkoutPolicy && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300"
            >
              Minimum order is {checkoutPolicy.minimumOrderMinor / 100} EGP.
            </div>
          )}

          {hasUnpriceableCartItem && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300"
            >
              A product or extra in your cart is no longer available. Remove it and choose it again
              before checkout.
            </div>
          )}

          {uncertainChanged && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300"
            >
              Your previous request may already have reached TUX. Restore your original order
              details and retry, or verify its status with TUX before clearing and creating a new
              order.
            </div>
          )}
          {submissionStatus === 'error' && !uncertainChanged && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300"
            >
              {rejectedCode === 'invalid_phone'
                ? 'The phone number was rejected. Please correct it and try again.'
                : rejectedCode === 'request_resolved'
                  ? 'This request was already resolved by TUX. Verify the result with TUX before ordering again.'
                  : rejectedCode
                    ? 'TUX could not accept this order. Check your details and try again.'
                    : 'We could not place your order or confirm its receipt. Your cart is saved. Retry without changing the order to avoid a duplicate request.'}
            </div>
          )}
        </div>
      )}

      {items.length > 0 && submissionStatus !== 'success' && (
        <div className="p-4 bg-[#111] border-t border-white/10">
          {checkoutEstimate && (
            <div className="mb-3 space-y-1 text-sm text-gray-300">
              <div className="flex justify-between">
                <span>Items</span>
                <span>{(checkoutEstimate.itemsSubtotalMinor / 100).toFixed(2)} EGP</span>
              </div>
              {checkoutEstimate.serviceChargeMinor > 0 && (
                <div className="flex justify-between">
                  <span>Service charge</span>
                  <span>{(checkoutEstimate.serviceChargeMinor / 100).toFixed(2)} EGP</span>
                </div>
              )}
              {checkoutEstimate.taxMinor > 0 && (
                <div className="flex justify-between">
                  <span>Tax/VAT</span>
                  <span>{(checkoutEstimate.taxMinor / 100).toFixed(2)} EGP</span>
                </div>
              )}
            </div>
          )}
          <div className="flex justify-between items-center mb-2 text-white">
            <span className="font-bold text-gray-400">Total</span>
            <span className="text-xl font-bold text-[#D4AF37]">{displayTotal}</span>
          </div>
          {submitting && (
            <p role="status" className="mb-2 text-sm text-gray-300">
              Sending your order. Please wait up to 15 seconds.
            </p>
          )}
          <div className="mb-4" />
          <button
            onClick={() => void handleCheckout()}
            disabled={isCheckoutDisabled}
            className={`w-full py-4 rounded-xl font-bold text-lg flex items-center justify-center gap-2 transition-all ${
              isCheckoutDisabled
                ? 'bg-gray-700 text-gray-400 cursor-not-allowed'
                : 'bg-[#D4AF37] hover:bg-[#F3D55B] text-black shadow-[0_0_15px_rgba(212,175,55,0.22)]'
            }`}
          >
            {submissionStatus === 'submitting' ? 'Placing Order…' : 'Place Order'}
          </button>
          <button
            onClick={handleClearCart}
            disabled={submissionStatus === 'submitting'}
            className="w-full mt-3 py-2 text-sm text-gray-500 hover:text-white transition-colors disabled:opacity-50"
          >
            Clear Cart
          </button>
        </div>
      )}
    </dialog>
  );
}
