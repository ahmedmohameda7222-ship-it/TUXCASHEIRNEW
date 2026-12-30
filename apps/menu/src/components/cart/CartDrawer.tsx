import { resolveMenuIngredientRemovals } from '@/context/menuProjection';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import type { OnlineOrderItemV1, OnlineOrderRequestV1 } from '@tux/order-intake-contracts';
import { type CartItem, useCart } from '@/context/CartContext';
import { cartLimitExcess } from '@/context/cartLimits';
import { type SupabaseProduct, useMenu } from '@/context/MenuContext';
import {
  menuExtraLabel,
  menuUnitPrice,
  sumMenuPrices,
  resolveMenuExtraSelections,
} from '@/context/menuProjection';
import { useCustomerAccount } from '@/account/CustomerAccount';
import { awaitWithAbort } from '@/lib/await-with-abort';
import type { SavedAddress } from '@/account/savedAddressContract';
import { DeliveryAddressPicker } from './DeliveryAddressPicker';
import {
  CartLinePhoto,
  ProductCustomizationDialog,
  customizedCartProduct,
  type ProductCustomization,
} from '@/components/order/ProductOrderCard';
import {
  deliveryQuoteKey,
  requestDeliveryQuote,
  DeliveryQuoteError,
  type DeliveryQuote,
} from '@/lib/delivery-checkout';
import { X, Plus, Minus, ShoppingBag, Check, Pencil, Trash2 } from 'lucide-react';
import { rememberTrackedOrder } from '@/lib/order-tracking';
import './cart-v14.css';
import { CHECKING_MENU_AVAILABILITY, orderingStatus, storeContact } from '@/lib/menu-presentation';
import {
  checkoutAttemptIdentityMatches,
  checkoutGeneration,
  finishDurableCheckout,
  hasPendingCheckoutJournal,
  loadPendingCheckoutAttempt,
  originalCheckoutRequest,
  persistPendingCheckoutAttempt,
  retirePendingCheckoutAttempt,
  withCheckoutLock,
  withCartMutationLock,
  type PendingCheckoutAttempt,
} from '@/lib/checkout-attempt';
import {
  configuredOrderShopId,
  orderIntakeUrl,
  OnlineOrderRejected,
  submitOnlineOrder,
} from '@/lib/order-intake';
import {
  buildRequestedPaymentAllocations,
  checkoutContactNumber,
  parseEgpMinor,
  resolveSplitPaymentInputs,
  type SplitPaymentDraft,
} from '@/lib/requested-payment';
import {
  calculatePublishedCheckoutEstimate,
  checkoutBlockReason,
  type PublishedPaymentMethodLabel,
} from '@/lib/published-checkout-policy';

type PaymentMethod = PublishedPaymentMethodLabel | '';
type SubmissionStatus = 'idle' | 'submitting' | 'success' | 'error';

function isOrderingClosure(code: string | null): boolean {
  return (
    code !== null &&
    [
      'shop_temporarily_closed',
      'online_orders_paused',
      'fulfillment_outside_hours',
      'online_ordering_outside_hours',
    ].includes(code)
  );
}
// These are authoritative policy/catalog denials, not customer input mistakes.
function isConfigurationRejection(code: string): boolean {
  return (
    isOrderingClosure(code) ||
    [
      'checkout_configuration_changed',
      'payment_method_unavailable',
      'minimum_order_not_met',
      'fulfillment_unavailable',
      'shop_unavailable',
      'shop_not_found',
      'item_unavailable',
      'invalid_selection',
    ].includes(code)
  );
}
type OrderIntent = Omit<OnlineOrderRequestV1, 'idempotencyKey'>;
const CHECKOUT_TIMEOUT_MS = 15_000;
const NOTE_DRAFT_KEY = 'tux:menu:order-note-draft:v1';
type NoteDraft = { scope: string; value: string; generation: string | null | undefined };
function readNoteDraft(): NoteDraft | null {
  try {
    const draft: unknown = JSON.parse(sessionStorage.getItem(NOTE_DRAFT_KEY) ?? 'null');
    if (!draft || typeof draft !== 'object') return null;
    const candidate = draft as Partial<NoteDraft>;
    if (
      typeof candidate.scope !== 'string' ||
      typeof candidate.value !== 'string' ||
      candidate.value.length > 1000 ||
      candidate.generation !== checkoutGeneration()
    )
      return null;
    return candidate as NoteDraft;
  } catch {
    return null;
  }
}
function persistNoteDraft(draft: NoteDraft | null) {
  try {
    if (draft && draft.value !== '' && draft.generation !== undefined)
      sessionStorage.setItem(NOTE_DRAFT_KEY, JSON.stringify(draft));
    else sessionStorage.removeItem(NOTE_DRAFT_KEY);
  } catch {
    // The current form still works when browser draft storage is unavailable.
  }
}

const money = (amount: number) =>
  `EGP ${amount.toLocaleString('en-EG', { maximumFractionDigits: 2 })}`;

export function CartDrawer() {
  const {
    items,
    storageStatus,
    isCartOpen,
    setIsCartOpen,
    adjustQuantity,
    replaceCartProduct,
    productEditRequest,
    requestProductEdit,
    clearProductEditRequest,
    removeFromCart,
    splitComboLine,
    clearCart,
    clearBrowsingBag,
    settleSubmittedCart,
  } = useCart();
  const {
    extrasByProduct,
    comboBeveragesByProduct,
    products,
    checkoutPolicy,
    displayCheckoutPolicy,
    checkoutPolicyEpoch,
    error: menuError,
    loading: menuLoading,
    refreshMenu,
    shop,
    invalidateCheckoutPolicy,
  } = useMenu();
  const contact = storeContact(shop);
  const account = useCustomerAccount();
  const [, navigate] = useLocation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submittingRef = useRef(false);
  const nameTouched = useRef(false);
  const phoneTouched = useRef(false);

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
  const [successOwner, setSuccessOwner] = useState<string | null | undefined>(undefined);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('');
  const [splitDraft, setSplitDraft] = useState<SplitPaymentDraft | null>(null);
  const [quoteReviewMinor, setQuoteReviewMinor] = useState<number | null>(null);
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [contactOwner, setContactOwner] = useState<string | null>(null);
  const [noteDraft, setNoteDraftState] = useState<NoteDraft | null>(readNoteDraft);
  const setNoteDraft = useCallback((next: NoteDraft | null) => {
    persistNoteDraft(next);
    setNoteDraftState(next);
  }, []);
  const [submissionStatus, setSubmissionStatus] = useState<SubmissionStatus>('idle');
  const [completionBlocked, setCompletionBlocked] = useState(false);
  const submitting = submissionStatus === 'submitting';
  const [uncertainChanged, setUncertainChanged] = useState(false);
  const [rejectedCode, setRejectedCode] = useState<string | null>(null);
  const [journalState] = useState(() => {
    try {
      return { attempt: loadPendingCheckoutAttempt(), invalid: false };
    } catch {
      return { attempt: null, invalid: true };
    }
  });
  const [invalidJournal, setInvalidJournal] = useState(journalState.invalid);
  const [pendingAttempt, setPendingAttempt] = useState<PendingCheckoutAttempt | null>(
    journalState.attempt,
  );
  useEffect(() => {
    const readJournal = (event: StorageEvent) => {
      if (event.key !== 'tux:menu:pending-online-order-attempt:v1' && event.key !== null) return;
      try {
        setPendingAttempt(loadPendingCheckoutAttempt());
        setInvalidJournal(false);
      } catch {
        setInvalidJournal(true);
      }
    };
    window.addEventListener('storage', readJournal);
    return () => window.removeEventListener('storage', readJournal);
  }, []);

  const generationRef = useRef<string | null | undefined>(undefined);
  const [externalCheckoutChanged, setExternalCheckoutChanged] = useState(false);
  useEffect(() => {
    const onGenerationChange = (event: StorageEvent) => {
      if (
        event.key !== 'tux:menu:checkout-generation:v1' ||
        event.newValue === generationRef.current
      )
        return;
      // Preserve the original generation fence. A cleared bag should not
      // retain a misleading checkout form or permit a second order.
      setExternalCheckoutChanged(true);
      setStage('bag');
    };
    window.addEventListener('storage', onGenerationChange);
    return () => window.removeEventListener('storage', onGenerationChange);
  }, []);

  useEffect(() => {
    try {
      generationRef.current = checkoutGeneration();
    } catch {
      // Sending will fail closed if durable retry storage is unavailable.
    }
  }, []);
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);
  const accountReady =
    account.configured &&
    !account.loading &&
    account.verified &&
    account.userId !== null &&
    account.profile !== null;
  const accountCanOpen = account.configured && !account.loading;
  const accountNeedsProfile =
    account.verified && account.userId !== null && account.profile === null;
  // A verified account is authoritative by default. While a session is checked,
  // or an account-owned attempt exists, do not silently fall back to guest.
  const orderMode =
    pendingAttempt?.customerAuthUserId ||
    account.loading ||
    account.verified ||
    account.email !== null ||
    (account.configured && account.error !== null)
      ? 'account'
      : 'guest';
  const selectedAccountId = accountReady ? account.userId : null;
  const accountModeUnavailable = orderMode === 'account' && !selectedAccountId;
  const contactScopeChanged = contactOwner !== selectedAccountId;
  // Free-text notes may contain personal details. Never carry them into a
  // different account or checkout mode; an uncertain order's original intent
  // remains separately identity-fenced in the existing retry journal.
  const noteScope = `${orderMode}:${account.userId ?? 'anonymous'}`;
  let noteGeneration: string | null | undefined;
  try {
    noteGeneration = checkoutGeneration();
  } catch {
    // No durable binding is possible if browser storage is disabled.
  }
  const noteMatches = noteDraft?.scope === noteScope && noteDraft.generation === noteGeneration;
  const orderNote = !account.loading && noteMatches ? noteDraft.value : '';
  useEffect(() => {
    if (!account.loading && noteDraft && !noteMatches) setNoteDraft(null);
  }, [account.loading, noteDraft, noteMatches, setNoteDraft]);
  useEffect(() => {
    if (items.length === 0 && pendingAttempt === null) setNoteDraft(null);
  }, [items.length, pendingAttempt, setNoteDraft]);
  const activeAccountRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    activeAccountRef.current = accountModeUnavailable ? undefined : selectedAccountId;
  }, [accountModeUnavailable, selectedAccountId]);
  const canViewSuccess =
    successOwner === null
      ? orderMode === 'guest' && !account.loading
      : typeof successOwner === 'string' && accountReady && account.userId === successOwner;
  const [fulfillment, setFulfillment] = useState<'PICKUP' | 'DELIVERY'>('PICKUP');
  const [addressSelection, setAddressSelection] = useState<{
    owner: string;
    address: SavedAddress;
  } | null>(null);
  const selectedAddress =
    addressSelection?.owner === selectedAccountId ? addressSelection.address : null;
  const setSelectedAddress = useCallback(
    (address: SavedAddress | null) =>
      setAddressSelection(
        address && selectedAccountId ? { owner: selectedAccountId, address } : null,
      ),
    [selectedAccountId],
  );
  // Display the last confirmed choices during a refresh, but never use them
  // as permission to quote or submit until current policy is verified.
  const deliveryPublished =
    displayCheckoutPolicy?.available === true &&
    displayCheckoutPolicy.orderTypes.includes('Delivery');
  const hasAllowedDelivery =
    checkoutPolicy?.available === true && checkoutPolicy.orderTypes.includes('Delivery');
  const isDelivery = fulfillment === 'DELIVERY';
  const [deliveryQuoteState, setDeliveryQuoteState] = useState<{
    key: string;
    displayKey: string;
    confirmed: boolean;
    quote?: DeliveryQuote;
    error?: string;
  } | null>(null);
  const [deliveryRefresh, setDeliveryRefresh] = useState(0);
  const [addressRefresh, setAddressRefresh] = useState(0);
  const [deliveryReviewRequired, setDeliveryReviewRequired] = useState(false);
  const deliveryQuoteRef = useRef(deliveryQuoteState);
  deliveryQuoteRef.current = deliveryQuoteState;
  const lastDeliveryOwner = useRef<string | null>(null);
  useEffect(() => {
    if (account.loading && orderMode === 'account') return;
    if (lastDeliveryOwner.current !== selectedAccountId) {
      lastDeliveryOwner.current = selectedAccountId;
      setSelectedAddress(null);
      setDeliveryQuoteState(null);
      setDeliveryReviewRequired(false);
      setFulfillment('PICKUP');
      setSplitDraft(null);
    }
  }, [selectedAccountId, account.loading, orderMode, setSelectedAddress]);

  const pendingIdentityMismatch =
    pendingAttempt !== null &&
    (accountModeUnavailable || !checkoutAttemptIdentityMatches(pendingAttempt, selectedAccountId));
  useEffect(() => {
    // Preserve contact during a transient verification of the same session;
    // never expose or reuse a previous subject's edited contact in another account.
    if (account.loading) return;
    if (contactOwner !== selectedAccountId) {
      nameTouched.current = false;
      phoneTouched.current = false;
      setCustomerName('');
      setCustomerPhone('');
      setContactOwner(selectedAccountId);
    }
    if (selectedAccountId === null || !account.verified || !account.profile) return;
    if (!nameTouched.current) setCustomerName(account.profile.name);
    if (!phoneTouched.current) setCustomerPhone(account.profile.contactNumber);
  }, [selectedAccountId, account.loading, account.verified, account.profile, contactOwner]);

  // Closing the sheet returns to review, without discarding an uncertain checkout attempt.
  useEffect(() => {
    if (!isCartOpen) setStage('bag');
  }, [isCartOpen]);

  useEffect(() => {
    if (submissionStatus === 'success' && !isCartOpen && items.length > 0 && !completionBlocked) {
      setSubmissionStatus('idle');
      setTrackedOrderNumber(null);
      setPendingRequestId(null);
      setStage('bag');
      setNoteDraft(null);
      setFulfillment('PICKUP');
      setSelectedAddress(null);
      setDeliveryReviewRequired(false);
      setPaymentMethod('');
      setSplitDraft(null);
      setQuoteReviewMinor(null);
    }
  }, [
    items.length,
    isCartOpen,
    submissionStatus,
    completionBlocked,
    setSelectedAddress,
    setNoteDraft,
  ]);

  const [editingProduct, setEditingProduct] = useState<{
    line: CartItem;
    product: SupabaseProduct;
    cartSnapshot: string;
    generation: string | null;
    owner: string | null;
  } | null>(null);
  const [editFeedback, setEditFeedback] = useState<string | null>(null);
  const latestCatalog = useRef({ products, extrasByProduct });
  useEffect(() => {
    latestCatalog.current = { products, extrasByProduct };
  }, [products, extrasByProduct]);

  const editBlocked =
    storageStatus !== 'ready' ||
    submitting ||
    pendingAttempt !== null ||
    account.loading ||
    accountModeUnavailable ||
    completionBlocked;

  useEffect(() => {
    // A desktop sidebar request mounts the Bag first. Open the nested native
    // product dialog only on the following render, once its parent is modal.
    if (!isCartOpen || !productEditRequest) return;
    clearProductEditRequest();
    const line = items.find((item) => item.id === productEditRequest);
    const product = products.find((item) => item.id === (line?.baseProductId ?? line?.id));
    try {
      if (stage !== 'bag' || editBlocked || hasPendingCheckoutJournal())
        throw new Error('Review or recover your previous checkout before editing products.');
      const cartSnapshot = localStorage.getItem('tux-cart');
      const generation = checkoutGeneration();
      if (
        cartSnapshot === null ||
        cartSnapshot !== JSON.stringify(items) ||
        generation !== generationRef.current
      )
        throw new Error('Your bag changed. Reload and review it before editing products.');
      if (!line || !product?.is_active || product.price_minor <= 0)
        throw new Error('This product is no longer available. Remove it from your bag.');
      setEditFeedback(null);
      setEditingProduct({ line, product, cartSnapshot, generation, owner: selectedAccountId });
    } catch (reason) {
      setEditFeedback(reason instanceof Error ? reason.message : 'Could not open this product.');
    }
  }, [
    isCartOpen,
    productEditRequest,
    stage,
    editBlocked,
    items,
    products,
    selectedAccountId,
    clearProductEditRequest,
  ]);

  useEffect(() => {
    if (!isCartOpen) {
      setEditingProduct(null);
      setEditFeedback(null);
    } else if (
      editingProduct &&
      (account.loading || activeAccountRef.current !== editingProduct.owner)
    ) {
      setEditingProduct(null);
      setEditFeedback('Your account changed. Review your bag again.');
    }
  }, [isCartOpen, editingProduct, account.loading, selectedAccountId, accountModeUnavailable]);

  const currentEditingProduct = editingProduct
    ? products.find((product) => product.id === editingProduct.product.id)
    : undefined;
  const commitProductEdit = async (choice: ProductCustomization) => {
    const editor = editingProduct;
    if (!editor || editBlocked) throw new Error('Review your bag before updating this product.');
    try {
      await withCheckoutLock(() =>
        withCartMutationLock(async () => {
          if (
            activeAccountRef.current !== editor.owner ||
            hasPendingCheckoutJournal() ||
            checkoutGeneration() !== editor.generation ||
            generationRef.current !== editor.generation
          )
            throw new Error(
              'Your checkout or account changed. Close the editor and review your bag.',
            );
          const latest = latestCatalog.current;
          const product = latest.products.find((entry) => entry.id === editor.product.id);
          if (!product?.is_active || product.price_minor <= 0)
            throw new Error('This product is no longer available.');
          const extraOptions = resolveMenuExtraSelections(
            latest.extrasByProduct[product.id] ?? [],
            choice.extras,
          );
          const removals = resolveMenuIngredientRemovals(
            product.removableIngredients ?? [],
            choice.removedIngredients,
          );
          const price = extraOptions
            ? menuUnitPrice(product.price, extraOptions, choice.quantity)
            : null;
          if (!extraOptions || removals === null || price !== choice.unitPrice)
            throw new Error('Choices or prices changed. Review this product again.');
          replaceCartProduct(
            editor.cartSnapshot,
            editor.line.id,
            customizedCartProduct(product, {
              ...choice,
              extras: extraOptions
                .map(({ id, name, price, quantity }) => ({ id, name, price, quantity }))
                .sort((a, b) => a.id.localeCompare(b.id)),
              removedIngredients: [...removals].sort((a, b) => a.id.localeCompare(b.id)),
            }),
            choice.quantity,
          );
          // Keep the selected payment method and its live complementary split.
          // Old exact quote review cannot authorize a different cart intent.
          setQuoteReviewMinor(null);
          setRejectedCode(null);
          setSubmissionStatus('idle');
        }),
      );
    } catch (reason) {
      if (
        reason instanceof Error &&
        (reason.message === 'checkout_lock_busy' || reason.message === 'checkout_lock_unavailable')
      )
        throw new Error('Your checkout is busy or unavailable. Review your bag and try again.', {
          cause: reason,
        });
      throw reason;
    }
  };

  const [comboBeverageSelections, setComboBeverageSelections] = useState<Record<string, string>>(
    {},
  );

  const canonicalUnitPrice = (item: (typeof items)[number]): number | null => {
    const productId = item.baseProductId ?? item.id;
    const currentProduct = products.find((product) => product.id === productId);
    if (
      currentProduct === undefined ||
      !currentProduct.is_active ||
      currentProduct.price_minor <= 0
    )
      return null;

    const selected = resolveMenuExtraSelections(
      extrasByProduct[productId] ?? [],
      item.extras ?? [],
    );
    if (
      selected === null ||
      resolveMenuIngredientRemovals(
        currentProduct.removableIngredients ?? [],
        item.removedIngredients ?? [],
      ) === null
    )
      return null;
    return menuUnitPrice(currentProduct.price, selected, item.quantity);
  };

  const cartLimitsExceeded = cartLimitExcess(items) > 0;
  const unavailablePersistedCombo = items.some((item) => {
    const productId = item.baseProductId ?? item.id;
    const product = products.find((entry) => entry.id === productId);
    return (
      product?.is_combo === true &&
      (!product.is_active || (comboBeveragesByProduct[productId] ?? []).length === 0)
    );
  });
  const comboSelectionMissing = items.some((item) => {
    const productId = item.baseProductId ?? item.id;
    const product = products.find((entry) => entry.id === productId);
    const options = comboBeveragesByProduct[productId] ?? [];
    return (
      product?.is_combo === true &&
      product.is_active &&
      options.length > 0 &&
      !options.some((option) => option.id === comboBeverageSelections[item.id])
    );
  });

  const staleIngredientChoice = items.some(
    (item) =>
      item.removedIngredients?.length &&
      resolveMenuIngredientRemovals(
        products.find((product) => product.id === (item.baseProductId ?? item.id))
          ?.removableIngredients ?? [],
        item.removedIngredients,
      ) === null,
  );
  const pricedTotal = sumMenuPrices(
    items.map((item) => ({ unitPrice: canonicalUnitPrice(item), quantity: item.quantity })),
  );
  const canonicalCartTotal = pricedTotal ?? 0;
  let pickupEstimate: ReturnType<typeof calculatePublishedCheckoutEstimate> | null = null;
  let priceEstimateUnavailable = false;
  if (displayCheckoutPolicy && pricedTotal !== null) {
    try {
      pickupEstimate = calculatePublishedCheckoutEstimate(
        displayCheckoutPolicy,
        canonicalCartTotal,
      );
    } catch {
      priceEstimateUnavailable = true;
    }
  }
  const hasUnpriceableCartItem = pricedTotal === null || priceEstimateUnavailable;
  const checkoutPolicyBlock = !checkoutPolicy?.available
    ? 'unavailable'
    : hasUnpriceableCartItem
      ? null
      : checkoutBlockReason(checkoutPolicy, canonicalCartTotal);
  const displayPickupAllowed =
    displayCheckoutPolicy?.available === true &&
    displayCheckoutPolicy.orderTypes.includes('Pick up');
  const hasAllowedPickup =
    checkoutPolicy?.available === true && checkoutPolicy.orderTypes.includes('Pick up');
  const orderItems: OnlineOrderItemV1[] | null = (() => {
    if (hasUnpriceableCartItem) return null;
    const result: OnlineOrderItemV1[] = [];
    for (const item of items) {
      const productId = item.baseProductId ?? item.id;
      const selected = resolveMenuExtraSelections(
        extrasByProduct[productId] ?? [],
        item.extras ?? [],
      );
      const product = products.find((p) => p.id === productId);
      const removals = resolveMenuIngredientRemovals(
        product?.removableIngredients ?? [],
        item.removedIngredients ?? [],
      );
      const beverage = comboBeverageSelections[item.id] ?? null;
      if (
        !selected ||
        removals === null ||
        !product?.is_active ||
        product.price_minor <= 0 ||
        (product.is_combo &&
          !comboBeveragesByProduct[productId]?.some((option) => option.id === beverage))
      )
        return null;
      result.push({
        productId,
        quantity: item.quantity,
        addonProductIds: selected
          .filter((extra) => extra.standaloneProductId !== undefined && extra.quantity === 1)
          .map((extra) => extra.id),
        modifierSelections: selected.flatMap((extra) =>
          extra.standaloneProductId !== undefined && extra.quantity === 1
            ? []
            : [{ modifierId: extra.modifierId, quantity: extra.quantity }],
        ),
        ...(removals.length ? { removedIngredientIds: removals.map((entry) => entry.id) } : {}),
        comboBeverageProductId: beverage,
        note: null,
      });
    }
    return result;
  })();
  const orderItemsKey = orderItems ? JSON.stringify(orderItems) : null;
  const deliveryPriceKey = JSON.stringify([
    canonicalCartTotal,
    displayCheckoutPolicy?.serviceChargeBps,
    displayCheckoutPolicy?.taxBps,
    displayCheckoutPolicy?.minimumOrderMinor,
    displayCheckoutPolicy?.paymentMethods,
  ]);
  const deliveryRequest = useMemo(() => {
    if (
      !isDelivery ||
      !deliveryPublished ||
      !selectedAccountId ||
      !selectedAddress ||
      !orderItemsKey ||
      !isCartOpen
    )
      return null;
    try {
      const shopId = configuredOrderShopId();
      const address = { id: selectedAddress.id, revision: selectedAddress.revision };
      const requestItems = JSON.parse(orderItemsKey) as OnlineOrderItemV1[];
      if (!requestItems.length) return null;
      const displayKey =
        deliveryQuoteKey(selectedAccountId, shopId, address, requestItems) + deliveryPriceKey;
      return {
        userId: selectedAccountId,
        shopId,
        address,
        items: requestItems,
        displayKey,
        key: JSON.stringify([displayKey, checkoutPolicyEpoch, deliveryRefresh]),
      };
    } catch {
      return null;
    }
  }, [
    isDelivery,
    deliveryPublished,
    selectedAccountId,
    selectedAddress,
    orderItemsKey,
    isCartOpen,
    deliveryPriceKey,
    checkoutPolicyEpoch,
    deliveryRefresh,
  ]);
  useEffect(() => {
    if (!deliveryRequest || !hasAllowedDelivery) return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CHECKOUT_TIMEOUT_MS);
    setDeliveryQuoteState((previous) => ({
      key: deliveryRequest.key,
      displayKey: deliveryRequest.displayKey,
      confirmed: false,
      ...(previous?.displayKey === deliveryRequest.displayKey && previous.quote
        ? { quote: previous.quote }
        : {}),
    }));
    void (async () => {
      try {
        const token = await awaitWithAbort(
          account.getVerifiedAccessToken(deliveryRequest.userId),
          controller.signal,
        );
        if (controller.signal.aborted) throw new DeliveryQuoteError('delivery_quote_unavailable');
        const quote = await requestDeliveryQuote({
          url: orderIntakeUrl(),
          shopId: deliveryRequest.shopId,
          address: deliveryRequest.address,
          items: deliveryRequest.items,
          accessToken: token,
          signal: controller.signal,
        });
        if (active && !controller.signal.aborted) {
          if (
            deliveryQuoteRef.current?.displayKey === deliveryRequest.displayKey &&
            deliveryQuoteRef.current.quote &&
            JSON.stringify(deliveryQuoteRef.current.quote) !== JSON.stringify(quote)
          ) {
            setDeliveryReviewRequired(true);
            setSplitDraft(null);
          }
          setDeliveryQuoteState({
            key: deliveryRequest.key,
            displayKey: deliveryRequest.displayKey,
            confirmed: true,
            quote,
          });
        }
      } catch (error) {
        if (active) {
          const code =
            error instanceof DeliveryQuoteError ? error.code : 'delivery_quote_unavailable';
          if (
            [
              'delivery_address_changed',
              'delivery_address_incomplete',
              'delivery_address_unavailable',
              'delivery_address_required',
            ].includes(code)
          ) {
            setSelectedAddress(null);
            setAddressRefresh((n) => n + 1);
            setRejectedCode(code);
            setSubmissionStatus('error');
          }
          setDeliveryQuoteState((previous) => ({
            key: deliveryRequest.key,
            displayKey: deliveryRequest.displayKey,
            confirmed: false,
            error: code,
            ...(code === 'delivery_quote_unavailable' &&
            previous?.displayKey === deliveryRequest.displayKey &&
            previous.quote
              ? { quote: previous.quote }
              : {}),
          }));
        }
      } finally {
        window.clearTimeout(timer);
      }
    })();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [deliveryRequest, hasAllowedDelivery, account.getVerifiedAccessToken, setSelectedAddress]);
  const displayedDeliveryQuote =
    deliveryRequest && deliveryQuoteState?.displayKey === deliveryRequest.displayKey
      ? (deliveryQuoteState.quote ?? null)
      : null;
  const validDeliveryQuote =
    hasAllowedDelivery &&
    deliveryRequest &&
    deliveryQuoteState?.key === deliveryRequest.key &&
    deliveryQuoteState.confirmed
      ? displayedDeliveryQuote
      : null;
  const currentDeliveryError =
    deliveryRequest && deliveryQuoteState?.key === deliveryRequest.key
      ? (deliveryQuoteState.error ?? null)
      : null;
  const checkoutEstimate = isDelivery ? displayedDeliveryQuote : pickupEstimate;
  const publishedMethods = displayCheckoutPolicy?.paymentMethods ?? [];
  const availablePaymentMethods = isDelivery
    ? displayedDeliveryQuote
      ? publishedMethods.filter((method) =>
          displayedDeliveryQuote.allowedPaymentPreferences.includes(
            method === 'Cash' ? 'CASH' : method === 'InstaPay' ? 'INSTAPAY' : 'MIXED',
          ),
        )
      : []
    : publishedMethods;
  const hasAllowedFulfillment = isDelivery
    ? Boolean(hasAllowedDelivery && selectedAccountId && validDeliveryQuote)
    : hasAllowedPickup;
  const hasAllowedPaymentMethod =
    paymentMethod !== '' &&
    checkoutPolicy?.paymentMethods.includes(paymentMethod) === true &&
    availablePaymentMethods.includes(paymentMethod);
  useEffect(() => {
    if (
      checkoutPolicy !== null &&
      (!isDelivery || validDeliveryQuote !== null || !hasAllowedDelivery) &&
      paymentMethod !== '' &&
      !availablePaymentMethods.includes(paymentMethod)
    )
      setPaymentMethod('');
  }, [
    availablePaymentMethods,
    checkoutPolicy,
    paymentMethod,
    isDelivery,
    validDeliveryQuote,
    hasAllowedDelivery,
  ]);
  // Public pickup always needs a contact number; older policy may be absent.
  const normalizedContact = checkoutContactNumber(customerPhone);
  const paymentPreference =
    paymentMethod === 'Cash'
      ? 'CASH'
      : paymentMethod === 'InstaPay'
        ? 'INSTAPAY'
        : paymentMethod === 'Mixed Payment'
          ? 'MIXED'
          : null;
  const splitTotalMinor = checkoutEstimate?.totalMinor ?? null;
  const { cash: splitCash, instaPay: splitInstaPay } = resolveSplitPaymentInputs(
    splitTotalMinor,
    splitDraft,
  );
  const paymentAllocations = buildRequestedPaymentAllocations(
    paymentPreference,
    checkoutEstimate?.totalMinor ?? null,
    splitCash,
    splitInstaPay,
  );
  const splitCashMinor = parseEgpMinor(splitCash);
  const splitInstaPayMinor = parseEgpMinor(splitInstaPay);
  const invalidSplitAmount = (value: string, minor: number | null) =>
    value !== '' &&
    (minor === null || minor <= 0 || (splitTotalMinor !== null && minor >= splitTotalMinor));
  const displayedCheckoutTotal = checkoutEstimate
    ? checkoutEstimate.totalMinor / 100
    : canonicalCartTotal;
  const displayTotal = hasUnpriceableCartItem
    ? 'Price unavailable'
    : isDelivery && !displayedDeliveryQuote && stage === 'checkout'
      ? 'Quote needed'
      : money(displayedCheckoutTotal);
  const isCustomerNameMissing = !customerName.trim() || customerName.trim().length > 100;

  const isCheckoutDisabled =
    storageStatus !== 'ready' ||
    invalidJournal ||
    externalCheckoutChanged ||
    cartLimitsExceeded ||
    checkoutPolicyBlock !== null ||
    submissionStatus === 'submitting' ||
    items.length === 0 ||
    hasUnpriceableCartItem ||
    unavailablePersistedCombo ||
    comboSelectionMissing ||
    accountModeUnavailable ||
    contactScopeChanged ||
    pendingIdentityMismatch ||
    isCustomerNameMissing ||
    !hasAllowedFulfillment ||
    !hasAllowedPaymentMethod ||
    normalizedContact === null ||
    paymentAllocations === null ||
    quoteReviewMinor !== null ||
    (isDelivery && deliveryReviewRequired);

  const handleStartOrdering = () => {
    if (completionBlocked) return;
    setSubmissionStatus('idle');
    setPendingRequestId(null);
    setTrackedOrderNumber(null);
    setStage('bag');
    setNoteDraft(null);
    setFulfillment('PICKUP');
    setSelectedAddress(null);
    setDeliveryReviewRequired(false);
    setPaymentMethod('');
    setSplitDraft(null);
    setQuoteReviewMinor(null);
    setIsCartOpen(false);
    navigate('/order-now');
  };

  const buildOrderIntent = (): OrderIntent => {
    if (
      !checkoutPolicy ||
      !hasAllowedFulfillment ||
      !hasAllowedPaymentMethod ||
      !checkoutEstimate ||
      !paymentPreference ||
      paymentAllocations === null ||
      normalizedContact === null ||
      quoteReviewMinor !== null ||
      isCustomerNameMissing ||
      !orderItems ||
      (isDelivery &&
        (deliveryReviewRequired || !selectedAccountId || !selectedAddress || !validDeliveryQuote))
    ) {
      throw new Error('order_intent_incomplete');
    }

    return {
      schemaVersion: 1,
      shopId: configuredOrderShopId(),
      customer: {
        name: customerName.trim(),
        phone: normalizedContact,
        address: null,
      },
      fulfillmentPreference: fulfillment,
      ...(isDelivery && selectedAddress && validDeliveryQuote
        ? {
            deliveryAddressId: selectedAddress.id,
            deliveryAddressRevision: selectedAddress.revision,
            deliveryQuote: {
              zoneId: validDeliveryQuote.zoneId,
              feeMinor: validDeliveryQuote.feeMinor,
              ...(validDeliveryQuote.zoneVersion && validDeliveryQuote.configurationVersion
                ? {
                    zoneVersion: validDeliveryQuote.zoneVersion,
                    configurationVersion: validDeliveryQuote.configurationVersion,
                  }
                : {}),
            },
          }
        : {}),
      paymentPreference,
      quotedTotalMinor: checkoutEstimate.totalMinor,
      paymentAllocations,
      items: orderItems,
      orderNote: orderNote.trim() || null,
    };
  };

  const handleCheckout = async () => {
    if (
      items.length === 0 ||
      submittingRef.current ||
      storageStatus !== 'ready' ||
      invalidJournal ||
      externalCheckoutChanged
    )
      return;
    if (pendingIdentityMismatch || accountModeUnavailable || contactScopeChanged) return;
    if (!checkoutPolicy || checkoutPolicyBlock === 'unavailable') {
      alert(orderingStatus(checkoutPolicy, shop, menuLoading, menuError));
      return;
    }
    if (checkoutPolicyBlock === 'minimum_order') {
      alert(`Minimum order is ${money(checkoutPolicy.minimumOrderMinor / 100)}.`);
      return;
    }
    if (isCustomerNameMissing) {
      alert('Please enter your name (up to 100 characters).');
      return;
    }
    if (!hasAllowedFulfillment) {
      alert(
        isDelivery
          ? 'Select an available delivery address and wait for its quote.'
          : 'Pickup ordering is temporarily unavailable.',
      );
      return;
    }
    if (normalizedContact === null) {
      alert('Please enter a valid Egyptian mobile contact number.');
      return;
    }
    if (
      !hasAllowedPaymentMethod ||
      paymentAllocations === null ||
      quoteReviewMinor !== null ||
      (isDelivery && deliveryReviewRequired)
    ) {
      alert('Choose a payment method and confirm the exact order total.');
      return;
    }
    if (hasUnpriceableCartItem) {
      alert(
        staleIngredientChoice
          ? 'Ingredient choices changed. Edit this product or remove it before checkout.'
          : 'A product or extra in your bag is no longer available. Please remove it and choose it again.',
      );
      return;
    }
    if (cartLimitsExceeded || unavailablePersistedCombo || comboSelectionMissing) return;

    await sendAttempt(false);
  };

  const sendAttempt = async (recovery: boolean) => {
    if (submittingRef.current || accountModeUnavailable || (!recovery && contactScopeChanged))
      return;
    submittingRef.current = true;
    setCompletionBlocked(false);
    setSubmissionStatus('submitting');
    setRejectedCode(null);
    headingRef.current?.focus({ preventScroll: true });
    try {
      await withCheckoutLock(async () => {
        const shared = loadPendingCheckoutAttempt();
        setPendingAttempt(shared);
        // Early freshness check; the authoritative snapshot check is repeated
        // under the bag lock at durable claim immediately before sending.
        if (!recovery && localStorage.getItem('tux-cart') !== JSON.stringify(items)) {
          setRejectedCode('checkout_changed_in_another_tab');
          setSubmissionStatus('error');
          return;
        }
        // A tab opened before another tab completed an order must refresh.
        if (generationRef.current === undefined || checkoutGeneration() !== generationRef.current) {
          setRejectedCode('checkout_changed_in_another_tab');
          setSubmissionStatus('error');
          return;
        }
        let attempt: PendingCheckoutAttempt;
        if (recovery) {
          if (!shared) {
            setRejectedCode('checkout_changed_in_another_tab');
            setSubmissionStatus('error');
            return;
          }
          attempt = shared;
        } else {
          const fingerprint = JSON.stringify(buildOrderIntent());
          if (shared && shared.fingerprint !== fingerprint) {
            setUncertainChanged(true);
            setSubmissionStatus('error');
            return;
          }
          attempt = shared ?? {
            fingerprint,
            idempotencyKey: crypto.randomUUID(),
            customerAuthUserId: selectedAccountId,
            cartSnapshot: JSON.stringify(items),
          };
        }
        if (!checkoutAttemptIdentityMatches(attempt, selectedAccountId)) {
          setUncertainChanged(true);
          setSubmissionStatus('error');
          return;
        }
        setUncertainChanged(false);
        const request = originalCheckoutRequest(attempt);
        let accessToken: string | undefined;
        if (attempt.customerAuthUserId !== null) {
          const authorityAbort = new AbortController();
          const authorityTimeout = window.setTimeout(
            () => authorityAbort.abort(),
            CHECKOUT_TIMEOUT_MS,
          );
          try {
            accessToken = await awaitWithAbort(
              account.getVerifiedAccessToken(attempt.customerAuthUserId),
              authorityAbort.signal,
            );
            authorityAbort.signal.throwIfAborted();
            if (!accessToken) throw new Error('customer_auth_unavailable');
          } catch {
            setRejectedCode('customer_auth_unavailable');
            setSubmissionStatus('error');
            return;
          } finally {
            window.clearTimeout(authorityTimeout);
          }
        }
        // The lock and token request may have outlived a sign-in or sign-out in another tab.
        if (activeAccountRef.current !== attempt.customerAuthUserId) {
          setRejectedCode('customer_auth_unavailable');
          setSubmissionStatus('error');
          return;
        }
        // Zone/config versions can change without altering the public
        // catalog. Before a NEW delivery order, re-quote while holding the
        // checkout lock. Existing uncertain attempts must replay identically.
        if (!shared && !recovery && request.fulfillmentPreference === 'DELIVERY') {
          if (!deliveryRequest || !validDeliveryQuote || !accessToken) {
            setRejectedCode('delivery_quote_changed');
            setSubmissionStatus('error');
            return;
          }
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), CHECKOUT_TIMEOUT_MS);
          try {
            const currentQuote = await requestDeliveryQuote({
              url: orderIntakeUrl(),
              shopId: deliveryRequest.shopId,
              address: deliveryRequest.address,
              items: deliveryRequest.items,
              accessToken,
              signal: controller.signal,
            });
            if (JSON.stringify(currentQuote) !== JSON.stringify(validDeliveryQuote)) {
              setDeliveryQuoteState({
                key: deliveryRequest.key,
                displayKey: deliveryRequest.displayKey,
                confirmed: true,
                quote: currentQuote,
              });
              setDeliveryReviewRequired(true);
              setSplitDraft(null);
              setRejectedCode('delivery_quote_changed');
              setSubmissionStatus('error');
              return;
            }
          } catch (reason) {
            setDeliveryQuoteState(null);
            setDeliveryRefresh((n) => n + 1);
            setRejectedCode(
              reason instanceof DeliveryQuoteError ? reason.code : 'delivery_quote_unavailable',
            );
            setSubmissionStatus('error');
            return;
          } finally {
            window.clearTimeout(timer);
          }
          if (activeAccountRef.current !== attempt.customerAuthUserId) {
            setRejectedCode('customer_auth_unavailable');
            setSubmissionStatus('error');
            return;
          }
        }
        const claimed = await withCartMutationLock(async () => {
          if (!recovery && !shared && localStorage.getItem('tux-cart') !== attempt.cartSnapshot) {
            setRejectedCode('checkout_changed_in_another_tab');
            setSubmissionStatus('error');
            return false;
          }
          if (activeAccountRef.current !== attempt.customerAuthUserId) {
            setRejectedCode('customer_auth_unavailable');
            setSubmissionStatus('error');
            return false;
          }
          persistPendingCheckoutAttempt(attempt);
          return true;
        });
        if (!claimed) return;
        setPendingAttempt(attempt);
        const abort = new AbortController();
        const timeout = window.setTimeout(() => abort.abort(), CHECKOUT_TIMEOUT_MS);
        try {
          const response = await submitOnlineOrder(request, abort.signal, accessToken);
          setSuccessOwner(attempt.customerAuthUserId);
          setPendingRequestId(response.requestId);
          let receiptDurable = true;
          if (response.orderNumber && response.trackingToken) {
            try {
              receiptDurable = rememberTrackedOrder(
                {
                  orderNumber: response.orderNumber,
                  trackingToken: response.trackingToken,
                  requestId: response.requestId,
                  rememberedAt: new Date().toISOString(),
                },
                attempt.customerAuthUserId,
              );
            } catch {
              receiptDurable = false;
            }
            setTrackedOrderNumber(response.orderNumber);
          } else {
            setTrackedOrderNumber(null);
          }
          setNoteDraft(null);
          setSubmissionStatus('success');
          try {
            if (!receiptDurable) throw new Error('checkout_receipt_storage_unavailable');
            generationRef.current = await withCartMutationLock(async () =>
              finishDurableCheckout(() =>
                settleSubmittedCart(
                  attempt.cartSnapshot ?? null,
                  activeAccountRef.current === attempt.customerAuthUserId,
                ),
              ),
            );
            setPendingAttempt(null);
          } catch {
            // The server received the order. Preserve the exact pending request
            // and receipt and prevent a fresh order until recovery can finish.
            setCompletionBlocked(true);
            setPendingAttempt(attempt);
          }
        } catch (error) {
          if (error instanceof OnlineOrderRejected) {
            if (isConfigurationRejection(error.code)) invalidateCheckoutPolicy();
            // A prior timed-out request may still be executing at the server.
            // A rejection after an uncertain earlier submission cannot prove it did not arrive.
            if (!shared) {
              // A definitive rejection retires only this request, not the
              // customer's draft. Rebind the note only if the very same
              // account, generation and persisted cart still own it.
              await withCartMutationLock(async () => {
                const keepNote =
                  activeAccountRef.current === attempt.customerAuthUserId &&
                  noteMatches &&
                  noteDraft &&
                  typeof attempt.cartSnapshot === 'string' &&
                  checkoutGeneration() === noteDraft.generation &&
                  localStorage.getItem('tux-cart') === attempt.cartSnapshot;
                const nextGeneration = retirePendingCheckoutAttempt();
                generationRef.current = nextGeneration;
                if (keepNote) setNoteDraft({ ...noteDraft, generation: nextGeneration });
              });
              setPendingAttempt(null);
              if (error.code === 'quote_changed' && error.currentTotalMinor !== undefined) {
                setQuoteReviewMinor(error.currentTotalMinor);
                setSplitDraft(null);
                void refreshMenu();
                if (isDelivery) setDeliveryRefresh((n) => n + 1);
              } else if (isDelivery && error.code === 'delivery_quote_changed') {
                setDeliveryReviewRequired(true);
                setDeliveryQuoteState(null);
                setDeliveryRefresh((n) => n + 1);
                setSplitDraft(null);
              } else if (
                isDelivery &&
                [
                  'delivery_address_changed',
                  'delivery_address_incomplete',
                  'delivery_address_unavailable',
                  'delivery_address_required',
                ].includes(error.code)
              ) {
                setSelectedAddress(null);
                setDeliveryQuoteState(null);
                setAddressRefresh((n) => n + 1);
              } else if (
                isDelivery &&
                [
                  'delivery_unavailable',
                  'delivery_closed',
                  'public_delivery_temporarily_disabled',
                  'payment_method_unavailable',
                  'fulfillment_unavailable',
                  'fulfillment_outside_hours',
                ].includes(error.code)
              ) {
                // A definite routing/policy denial invalidates the previously
                // displayed quote, rather than allowing repeated stale sends.
                setDeliveryQuoteState(null);
                setDeliveryRefresh((n) => n + 1);
                setSplitDraft(null);
              }
            } else if (
              isConfigurationRejection(error.code) ||
              error.code === 'quote_changed' ||
              (request.fulfillmentPreference === 'DELIVERY' &&
                [
                  'delivery_quote_changed',
                  'delivery_address_changed',
                  'delivery_address_incomplete',
                  'delivery_address_unavailable',
                  'delivery_address_required',
                  'delivery_unavailable',
                  'delivery_closed',
                  'public_delivery_temporarily_disabled',
                ].includes(error.code))
            ) {
              // A prior timed-out POST could still finish. Never replace its
              // allocation or key with a changed quote without verification.
              setUncertainChanged(true);
            }
            setRejectedCode(error.code);
          }
          setSubmissionStatus('error');
        } finally {
          window.clearTimeout(timeout);
        }
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'checkout_journal_invalid')
        setInvalidJournal(true);
      setRejectedCode(
        error instanceof Error && error.message === 'checkout_journal_invalid'
          ? 'checkout_journal_invalid'
          : error instanceof Error && error.message === 'checkout_lock_busy'
            ? 'checkout_lock_busy'
            : 'checkout_storage_unavailable',
      );
      setSubmissionStatus('error');
    } finally {
      submittingRef.current = false;
    }
  };

  const handleClearCart = async () => {
    if (submittingRef.current) return;
    if (storageStatus === 'unavailable' && !pendingAttempt && clearBrowsingBag()) {
      // Only clear in-memory browsing state, not the shared cart or journal.
      setStage('bag');
      setNoteDraft(null);
      setPaymentMethod('');
      setSplitDraft(null);
      return;
    }
    try {
      await withCheckoutLock(() =>
        withCartMutationLock(async () => {
          const journalExists = hasPendingCheckoutJournal();
          if (
            journalExists &&
            !window.confirm(
              'The previous order may already have reached TUX. Only clear this attempt if you have verified its status with TUX. Clear anyway?',
            )
          )
            return;
          if (checkoutGeneration() !== generationRef.current) {
            setRejectedCode('checkout_changed_in_another_tab');
            setSubmissionStatus('error');
            return;
          }
          if (
            storageStatus === 'ready' &&
            localStorage.getItem('tux-cart') !== JSON.stringify(items) &&
            (items.length !== 0 || localStorage.getItem('tux-cart') !== null)
          ) {
            setRejectedCode('checkout_changed_in_another_tab');
            setSubmissionStatus('error');
            return;
          }
          generationRef.current = finishDurableCheckout(clearCart);
          setInvalidJournal(false);
          setUncertainChanged(false);
          setCompletionBlocked(false);
          setPendingAttempt(null);
          setSubmissionStatus('idle');
          setPendingRequestId(null);
          setTrackedOrderNumber(null);
          setStage('bag');
          setNoteDraft(null);
          setPaymentMethod('');
          setSplitDraft(null);
          setQuoteReviewMinor(null);
        }),
      );
    } catch (reason) {
      setRejectedCode(
        reason instanceof Error && reason.message === 'checkout_lock_busy'
          ? 'checkout_lock_busy'
          : 'checkout_storage_unavailable',
      );
      setSubmissionStatus('error');
    }
  };

  const handleWhatsAppContinuation = () => {
    if (!pendingRequestId || !canViewSuccess || !contact.whatsapp) return;
    const message = encodeURIComponent(
      `Hello ${contact.name}, I need help with online order ${trackedOrderNumber ?? pendingRequestId}.`,
    );
    window.open(
      `https://wa.me/${contact.whatsapp}?text=${message}`,
      '_blank',
      'noopener,noreferrer',
    );
  };

  if (!isCartOpen) return null;

  const reviewing = stage === 'bag' && submissionStatus !== 'success';
  const checkoutBlocked =
    storageStatus !== 'ready' ||
    invalidJournal ||
    externalCheckoutChanged ||
    cartLimitsExceeded ||
    checkoutPolicyBlock !== null ||
    (!hasAllowedPickup && !hasAllowedDelivery) ||
    hasUnpriceableCartItem ||
    unavailablePersistedCombo ||
    comboSelectionMissing ||
    publishedMethods.length === 0;
  const openCheckout = () => {
    if (checkoutBlocked || items.length === 0) return;
    setStage('checkout');
    // Avoid shifting scroll position on a mobile sheet when its geometry changes.
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  };
  const showRecovery = Boolean(
    (pendingAttempt ||
      (invalidJournal && (storageStatus !== 'unavailable' || !navigator.locks?.request))) &&
    !submitting &&
    submissionStatus !== 'success',
  );
  // The rejection describes this replay, not the outcome of an earlier
  // unacknowledged POST. Keep the durable recovery warning, but include
  // explicit closure feedback rather than suppressing it with uncertainty.
  const recoveryClosureMessage =
    showRecovery && uncertainChanged && isOrderingClosure(rejectedCode)
      ? rejectedCode === 'shop_temporarily_closed'
        ? "We're temporarily closed."
        : rejectedCode === 'online_orders_paused'
          ? 'Online orders are currently paused.'
          : rejectedCode === 'fulfillment_outside_hours'
            ? pendingAttempt &&
              originalCheckoutRequest(pendingAttempt).fulfillmentPreference === 'DELIVERY'
              ? 'Delivery is closed right now.'
              : 'Pickup is closed right now.'
            : 'Online ordering is closed right now.'
      : null;
  const recoveryMessage = invalidJournal
    ? 'Your previous checkout could not be restored. An order may already have reached TUX. Verify its status with TUX before clearing this attempt.'
    : pendingIdentityMismatch
      ? 'Your previous order may already have reached TUX. Sign in to the original account, or sign out if it was a guest order, before retrying. Do not start a new order until its status is verified.'
      : uncertainChanged
        ? `${recoveryClosureMessage ? recoveryClosureMessage + ' ' : ''}Your previous request may already have reached TUX. Restore your original order details and retry, or verify its status with TUX before clearing and creating a new order.`
        : submissionStatus === 'error' && !rejectedCode
          ? 'We could not place your order or confirm its receipt. Your bag is saved. Retry without changing the order to avoid a duplicate request.'
          : 'A previous order may have reached TUX. Retry its exact original details before creating another order.';
  const alerts = (
    <>
      {editFeedback && (
        <p role="alert" className="v14-cart-alert">
          {editFeedback}
        </p>
      )}
      {externalCheckoutChanged && (
        <div>
          <p role="status" className="v14-cart-alert">
            Checkout changed in another tab. Refresh this page before placing another order.
          </p>
          <button
            type="button"
            className="v14-cart-outline"
            onClick={() => window.location.reload()}
          >
            Refresh menu
          </button>
        </div>
      )}
      {storageStatus !== 'ready' && (
        <p role="alert" className="v14-cart-alert">
          {storageStatus === 'invalid'
            ? 'Your saved bag could not be restored safely. Clear the saved bag to start again.'
            : !navigator.locks?.request
              ? 'Secure checkout recovery storage is unavailable. Use an updated browser to order. Your bag is for browsing only.'
              : 'Your bag cannot be saved in this browser. Enable browser storage and reload to order.'}
        </p>
      )}
      {checkoutPolicyBlock === 'unavailable' && !isOrderingClosure(rejectedCode) && (
        <p
          role={menuLoading || menuError === CHECKING_MENU_AVAILABILITY ? 'status' : 'alert'}
          className="v14-cart-alert"
        >
          {orderingStatus(checkoutPolicy, shop, menuLoading, menuError)}
        </p>
      )}
      {checkoutPolicyBlock === 'minimum_order' && checkoutPolicy && (
        <p role="alert" className="v14-cart-alert">
          Minimum order is {money(checkoutPolicy.minimumOrderMinor / 100)}.
        </p>
      )}
      {checkoutPolicy?.available && publishedMethods.length === 0 && (
        <p role="alert" className="v14-cart-alert">
          No payment methods are currently available.
        </p>
      )}
      {cartLimitsExceeded && (
        <p role="alert" className="v14-cart-alert">
          Your bag can contain up to 50 product lines and 100 items per line. Reduce quantities or
          remove a product to continue.
        </p>
      )}
      {comboSelectionMissing && (
        <p role="alert" className="v14-cart-alert">
          Select a beverage for every combo.
          {stage === 'checkout' ? ' Return to your bag to update the selection.' : ''}
        </p>
      )}
      {hasUnpriceableCartItem && (
        <p role="alert" className="v14-cart-alert">
          {priceEstimateUnavailable
            ? 'The total cannot be calculated safely. Reduce quantities or remove a product before checkout.'
            : staleIngredientChoice
              ? 'Ingredient choices changed. Edit this product or remove it before checkout.'
              : 'A product or extra in your bag is no longer available. Edit this product or remove it before checkout.'}
        </p>
      )}
      {pendingIdentityMismatch && !showRecovery && (
        <p role="alert" className="v14-cart-alert">
          Your previous order may already have reached TUX. Sign in to the original account, or sign
          out if it was a guest order, before retrying. Do not start a new order until its status is
          verified.
        </p>
      )}
      {accountModeUnavailable && !pendingIdentityMismatch && (
        <p role="alert" className="v14-cart-alert">
          {account.loading
            ? 'Checking your account…'
            : 'Sign in and complete your verified account profile before placing your order.'}
        </p>
      )}
      {uncertainChanged && !showRecovery && (
        <p role="alert" className="v14-cart-alert">
          Your previous request may already have reached TUX. Restore your original order details
          and retry, or verify its status with TUX before clearing and creating a new order.
        </p>
      )}
      {submissionStatus === 'error' &&
        !uncertainChanged &&
        !externalCheckoutChanged &&
        (!showRecovery || rejectedCode) && (
          <p role="alert" className="v14-cart-alert">
            {isOrderingClosure(rejectedCode)
              ? rejectedCode === 'shop_temporarily_closed'
                ? "We're temporarily closed. Your bag is saved."
                : rejectedCode === 'online_orders_paused'
                  ? 'Online orders are currently paused. Your bag is saved.'
                  : rejectedCode === 'fulfillment_outside_hours'
                    ? isDelivery
                      ? 'Delivery is closed right now. Your bag is saved.'
                      : 'Pickup is closed right now. Your bag is saved.'
                    : checkoutPolicy && !checkoutPolicy.available
                      ? `${orderingStatus(checkoutPolicy, shop, menuLoading, menuError)} Your bag is saved.`
                      : 'Online ordering is closed right now. Your bag is saved.'
              : rejectedCode === 'customer_auth_unavailable'
                ? 'Sign in again using the account you selected. No new order was sent.'
                : rejectedCode === 'delivery_quote_unavailable'
                  ? 'Could not verify the delivery quote. Your bag is saved; try again.'
                  : rejectedCode === 'delivery_quote_changed'
                    ? 'The delivery fee or zone changed. Review the refreshed quote before placing your order.'
                    : rejectedCode === 'delivery_address_incomplete'
                      ? 'Add an apartment number to your saved address before placing a delivery order.'
                      : rejectedCode === 'delivery_address_changed' ||
                          rejectedCode === 'delivery_address_unavailable' ||
                          rejectedCode === 'delivery_address_required'
                        ? 'Select your saved address again before placing your order.'
                        : rejectedCode === 'delivery_unavailable'
                          ? 'Sorry, we don’t deliver to this address yet. Choose pickup or another address.'
                          : rejectedCode === 'delivery_closed'
                            ? 'Delivery is closed right now. Choose pickup or try again during delivery hours.'
                            : rejectedCode === 'public_delivery_temporarily_disabled'
                              ? 'Delivery is temporarily unavailable. Choose pickup or try again later.'
                              : rejectedCode === 'customer_auth_required'
                                ? 'Delivery requires a signed-in verified account.'
                                : rejectedCode === 'invalid_phone' ||
                                    rejectedCode === 'customer_phone_required'
                                  ? 'Enter a valid contact number and try again.'
                                  : rejectedCode === 'quote_changed'
                                    ? 'Your order total changed. Review the updated total before placing an order.'
                                    : rejectedCode === 'checkout_configuration_changed'
                                      ? 'The menu changed. Review the refreshed choices and total before ordering.'
                                      : rejectedCode === 'checkout_details_required'
                                        ? 'Checkout details changed. Reload the menu and review your payment choice.'
                                        : rejectedCode === 'checkout_changed_in_another_tab'
                                          ? 'Checkout changed in another tab. Refresh this page before placing another order.'
                                          : rejectedCode === 'checkout_lock_busy'
                                            ? 'Another tab is sending an order. Wait and retry after checking its status.'
                                            : rejectedCode === 'checkout_journal_invalid'
                                              ? 'The previous checkout could not be restored. Verify its status with TUX before clearing it.'
                                              : rejectedCode === 'checkout_storage_unavailable'
                                                ? 'Secure checkout recovery storage is unavailable. Use an updated browser and allow local storage.'
                                                : rejectedCode === 'request_resolved'
                                                  ? 'This request was already resolved by TUX. Verify the result with TUX before ordering again.'
                                                  : rejectedCode
                                                    ? 'TUX could not accept this order. Check your details and try again.'
                                                    : 'We could not place your order or confirm its receipt. Your bag is saved. Retry without changing the order to avoid a duplicate request.'}
          </p>
        )}
    </>
  );
  const totals = (label: 'Subtotal' | 'Total') => (
    <>
      {checkoutEstimate &&
        (checkoutEstimate.serviceChargeMinor > 0 ||
          checkoutEstimate.taxMinor > 0 ||
          (isDelivery && displayedDeliveryQuote)) && (
          <div className="v14-cart-costs">
            <div>
              <span>Subtotal</span>
              <span>{money(checkoutEstimate.itemsSubtotalMinor / 100)}</span>
            </div>
            {checkoutEstimate.serviceChargeMinor > 0 && (
              <div>
                <span>Service charge</span>
                <span>{money(checkoutEstimate.serviceChargeMinor / 100)}</span>
              </div>
            )}
            {isDelivery && displayedDeliveryQuote && (
              <div>
                <span>Delivery fee</span>
                <span>{money(displayedDeliveryQuote.feeMinor / 100)}</span>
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
        if (event.key !== 'Tab' || editingProduct) return;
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
            {canViewSuccess ? (
              <>
                {trackedOrderNumber ? (
                  <>
                    <h3>Order number</h3>
                    <strong className="v14-cart-order-number">{trackedOrderNumber}</strong>
                  </>
                ) : (
                  <p>Your order number is not available yet. Contact TUX if you need help.</p>
                )}
                <p>Your order has been received. Track it for confirmation and updates.</p>
                {trackedOrderNumber && (
                  <button
                    type="button"
                    className="v14-cart-primary"
                    onClick={() => {
                      setIsCartOpen(false);
                      navigate(
                        successOwner && pendingRequestId
                          ? '/track-order?request=' + encodeURIComponent(pendingRequestId)
                          : '/track-order',
                      );
                    }}
                  >
                    Track your order
                  </button>
                )}
                {contact.whatsapp && (
                  <button
                    type="button"
                    className="v14-cart-outline"
                    onClick={handleWhatsAppContinuation}
                  >
                    Contact {contact.name} on WhatsApp
                  </button>
                )}
              </>
            ) : (
              <>
                <h3>Previous checkout completed</h3>
                <p>
                  This order belongs to the account that placed it. Sign in with that account to
                  view its status or receipt.
                </p>
              </>
            )}
            {completionBlocked && (
              <p role="status" className="v14-cart-alert">
                {canViewSuccess
                  ? 'Your order was received, but checkout could not finish saving. Track your order or refresh and retry the previous order before starting another.'
                  : 'The order was received, but checkout could not finish saving. Restore the original checkout account and verify the order before starting another.'}
              </p>
            )}
            <button
              type="button"
              className="v14-cart-text"
              onClick={handleStartOrdering}
              disabled={completionBlocked}
            >
              Start another order
            </button>
          </section>
        ) : items.length === 0 ? (
          <section className="v14-cart-empty">
            <ShoppingBag size={36} strokeWidth={1.5} />
            <strong>Your bag is empty.</strong>
            <p>Find something delicious on the menu.</p>
            {(storageStatus !== 'ready' || externalCheckoutChanged) && alerts}
            {storageStatus === 'invalid' && !pendingAttempt && !invalidJournal && (
              <button type="button" className="v14-cart-outline" onClick={handleClearCart}>
                Clear saved bag
              </button>
            )}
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
                      <CartLinePhoto
                        product={products.find(
                          (product) => product.id === (item.baseProductId ?? item.id),
                        )}
                      />
                      <div className="v14-cart-line-description">
                        <h3>{item.baseProductName || item.name}</h3>
                        {item.extras && item.extras.length > 0 && (
                          <p>Extras: {item.extras.map(menuExtraLabel).join(', ')}</p>
                        )}
                        {item.removedIngredients?.map((entry) => (
                          <p className="ingredient-without" key={entry.id}>
                            Without {entry.label}
                          </p>
                        ))}
                      </div>
                      <strong>
                        {unitPrice === null
                          ? 'Price unavailable'
                          : money(unitPrice * item.quantity)}
                      </strong>
                    </div>
                    {beverageOptions.length > 0 && (
                      <>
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
                        {beverageOptions.length > 1 && item.quantity > 1 && (
                          <button
                            type="button"
                            className="v14-cart-outline"
                            disabled={submitting || items.length >= 50}
                            onClick={() =>
                              void splitComboLine(item.id).catch((reason) =>
                                setEditFeedback(
                                  reason instanceof Error
                                    ? reason.message
                                    : 'Could not split this combo.',
                                ),
                              )
                            }
                          >
                            Choose a different beverage for one combo
                          </button>
                        )}
                      </>
                    )}
                    <div className="v14-cart-line-actions">
                      <div className="v14-cart-stepper">
                        <button
                          aria-label={`Decrease quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting}
                          onClick={() => adjustQuantity(item.id, -1)}
                        >
                          <Minus size={16} />
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          aria-label={`Increase quantity of ${item.baseProductName || item.name}`}
                          disabled={submitting || item.quantity >= 100}
                          onClick={() => adjustQuantity(item.id, 1)}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                      <button
                        type="button"
                        className="bag-line-edit"
                        disabled={editBlocked}
                        onClick={() => requestProductEdit(item.id)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        Edit product
                      </button>
                      <button
                        aria-label={`Remove ${item.baseProductName || item.name}`}
                        disabled={submitting}
                        onClick={() => removeFromCart(item.id)}
                        className="bag-line-remove"
                      >
                        <Trash2 size={14} aria-hidden="true" />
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
            <div className="v14-cart-bag-note-row">
              {(!checkoutPolicy?.available || !deliveryPublished) && (
                <p className="v14-cart-note">
                  {checkoutPolicy?.available
                    ? 'Pickup only. Pay when you collect.'
                    : 'You can review or edit your bag while ordering is unavailable.'}
                </p>
              )}
              {!showRecovery && (
                <button
                  onClick={handleClearCart}
                  disabled={submitting}
                  className="v14-cart-text v14-cart-clear"
                >
                  {storageStatus === 'invalid' ? 'Clear saved bag' : 'Clear bag'}
                </button>
              )}
            </div>
            {alerts}
          </>
        ) : (
          <div className="v14-cart-form">
            {items.some(
              (item) =>
                item.removedIngredients?.length ||
                item.extras?.length ||
                products.find((product) => product.id === (item.baseProductId ?? item.id))
                  ?.removableIngredients?.length,
            ) && (
              <section className="v14-cart-customization-summary" aria-label="Order customization">
                <h3>Order customization</h3>
                {items.map((item) => {
                  const available =
                    products.find((product) => product.id === (item.baseProductId ?? item.id))
                      ?.removableIngredients ?? [];
                  if (!available.length && !item.removedIngredients?.length && !item.extras?.length)
                    return null;
                  return (
                    <div key={item.id}>
                      <strong>
                        {item.quantity} × {item.baseProductName ?? item.name}
                      </strong>
                      {item.extras?.map((extra) => (
                        <p key={extra.id}>+ {menuExtraLabel(extra)}</p>
                      ))}
                      {item.removedIngredients?.map((entry) => (
                        <p className="ingredient-without" key={entry.id}>
                          Without {entry.label}
                        </p>
                      ))}
                    </div>
                  );
                })}
              </section>
            )}

            {accountReady ? (
              <p className="v14-cart-hint">Ordering with your account</p>
            ) : accountCanOpen ? (
              <section className="v14-cart-account-prompt" aria-label="Customer account">
                <button
                  type="button"
                  disabled={submitting}
                  className="v14-cart-outline v14-cart-account-button"
                  onClick={() => {
                    setIsCartOpen(false);
                    navigate('/account');
                  }}
                >
                  {accountNeedsProfile ? 'Complete account' : 'Sign in or create account'}
                </button>
                {!accountNeedsProfile && (
                  <p className="v14-cart-hint">
                    Create an account to track your orders and view order history.
                  </p>
                )}
              </section>
            ) : null}
            <section aria-labelledby="checkout-contact-title">
              <h3 id="checkout-contact-title">Contact details</h3>
              <label className="v14-cart-field" htmlFor="checkout-customer-name">
                Your name{' '}
                <span className="v14-cart-required-mark" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="checkout-customer-name"
                aria-label="Your name"
                type="text"
                autoComplete="name"
                maxLength={100}
                disabled={submitting || accountModeUnavailable || contactScopeChanged}
                value={contactScopeChanged ? '' : customerName}
                onChange={(event) => {
                  nameTouched.current = true;
                  setCustomerName(event.target.value);
                }}
                placeholder="Full name"
                aria-required="true"
              />
              <label className="v14-cart-field" htmlFor="checkout-customer-phone">
                Contact number{' '}
                <span className="v14-cart-required-mark" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="checkout-customer-phone"
                aria-label="Contact number"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                disabled={submitting || accountModeUnavailable || contactScopeChanged}
                value={contactScopeChanged ? '' : customerPhone}
                onChange={(event) => {
                  phoneTouched.current = true;
                  setCustomerPhone(event.target.value);
                }}
                placeholder="01XXXXXXXXX"
                maxLength={50}
                aria-required="true"
                aria-invalid={customerPhone.trim() !== '' && normalizedContact === null}
              />
              <p className="v14-cart-hint">
                {customerPhone.trim() !== '' && normalizedContact === null
                  ? 'Enter a valid Egyptian mobile contact number.'
                  : 'So TUX can contact you about your order.'}
              </p>
            </section>
            <section>
              <label className="v14-cart-field" htmlFor="checkout-order-note">
                Order note (optional)
              </label>
              <textarea
                id="checkout-order-note"
                rows={3}
                maxLength={1000}
                dir="auto"
                disabled={submitting || pendingAttempt !== null || accountModeUnavailable}
                value={orderNote}
                onChange={(event) =>
                  setNoteDraft({
                    scope: noteScope,
                    value: event.target.value,
                    generation: noteGeneration,
                  })
                }
                placeholder="Anything we should know about your order?"
              />
            </section>
            <section aria-labelledby="checkout-collection-title">
              <h3 id="checkout-collection-title">Pickup or delivery</h3>
              <div className="v14-cart-options">
                <button
                  type="button"
                  disabled={!hasAllowedPickup || submitting}
                  aria-pressed={!isDelivery && displayPickupAllowed}
                  className={`v14-cart-option ${!isDelivery && displayPickupAllowed ? 'v14-cart-selected' : ''}`}
                  onClick={() => {
                    setFulfillment('PICKUP');
                    setPaymentMethod('');
                    setSplitDraft(null);
                    setQuoteReviewMinor(null);
                    setDeliveryReviewRequired(false);
                  }}
                >
                  {!isDelivery ? '✓ ' : ''}Pickup
                </button>
                {!deliveryPublished ? (
                  <button
                    type="button"
                    disabled
                    aria-label="Delivery – Currently unavailable"
                    className="v14-cart-option v14-cart-option-disabled"
                  >
                    Delivery<small>Unavailable</small>
                  </button>
                ) : selectedAccountId ? (
                  <button
                    type="button"
                    disabled={submitting || !hasAllowedDelivery}
                    aria-pressed={isDelivery}
                    className={`v14-cart-option ${isDelivery ? 'v14-cart-selected' : ''}`}
                    onClick={() => {
                      setFulfillment('DELIVERY');
                      setPaymentMethod('');
                      setSplitDraft(null);
                      setQuoteReviewMinor(null);
                    }}
                  >
                    Delivery
                  </button>
                ) : null}
              </div>
            </section>
            {isDelivery && selectedAccountId && deliveryPublished && (
              <DeliveryAddressPicker
                key={`${selectedAccountId}:${addressRefresh}`}
                userId={selectedAccountId}
                selected={selectedAddress}
                onSelect={setSelectedAddress}
                disabled={submitting}
              />
            )}
            {isDelivery && selectedAddress && (
              <section aria-label="Delivery quote" className="v14-delivery-quote">
                {displayedDeliveryQuote && (
                  <p role="status">
                    {displayedDeliveryQuote.zoneName} · Delivery{' '}
                    {money(displayedDeliveryQuote.feeMinor / 100)}
                  </p>
                )}
                {validDeliveryQuote ? null : currentDeliveryError ? (
                  <>
                    <p role="alert" className="v14-cart-alert">
                      {currentDeliveryError === 'minimum_order_not_met'
                        ? 'The order does not meet the minimum for this delivery zone.'
                        : currentDeliveryError === 'delivery_closed'
                          ? 'Delivery is closed right now.'
                          : currentDeliveryError === 'delivery_unavailable'
                            ? 'Sorry, we don’t deliver to this address yet.'
                            : 'Could not verify delivery or its price. Select or refresh the address and try again.'}
                    </p>
                    <button
                      type="button"
                      className="v14-cart-outline"
                      disabled={submitting}
                      onClick={() => setDeliveryRefresh((n) => n + 1)}
                    >
                      Check delivery again
                    </button>
                  </>
                ) : deliveryRequest ? (
                  <p role="status">Checking delivery availability and fee…</p>
                ) : (
                  <p role="status">Complete your bag before checking delivery.</p>
                )}
              </section>
            )}
            {isDelivery && deliveryReviewRequired && validDeliveryQuote && (
              <section className="v14-cart-quote-review" aria-label="Updated delivery fee">
                <h3>Delivery fee changed</h3>
                <p>
                  Your updated delivery fee is {money(validDeliveryQuote.feeMinor / 100)} and total
                  is {money(validDeliveryQuote.totalMinor / 100)}.
                </p>
                <button
                  type="button"
                  className="v14-cart-primary"
                  disabled={submitting || !validDeliveryQuote || checkoutPolicy === null}
                  onClick={() => {
                    setDeliveryReviewRequired(false);
                    setRejectedCode(null);
                    setSubmissionStatus('idle');
                  }}
                >
                  Confirm updated total
                </button>
              </section>
            )}
            <section aria-labelledby="checkout-payment-title">
              <h3 id="checkout-payment-title">
                {isDelivery ? 'Payment on delivery' : 'Payment at pickup'}
              </h3>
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
                    {paymentMethod === method && <Check size={14} aria-hidden="true" />}
                    <span>{method === 'Mixed Payment' ? 'Split payment' : method}</span>
                  </button>
                ))}
              </div>
              {paymentPreference === 'MIXED' && (
                <fieldset className="v14-cart-split">
                  <legend>Split total {displayTotal}</legend>
                  <div className="v14-cart-split-fields">
                    <label className="v14-cart-field">
                      Cash amount (EGP)
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Amount"
                        maxLength={20}
                        value={splitCash}
                        disabled={submitting}
                        aria-invalid={invalidSplitAmount(splitCash, splitCashMinor)}
                        onChange={(event) =>
                          setSplitDraft({ method: 'CASH', value: event.target.value })
                        }
                      />
                    </label>
                    <label className="v14-cart-field">
                      InstaPay amount (EGP)
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Amount"
                        maxLength={20}
                        value={splitInstaPay}
                        disabled={submitting}
                        aria-invalid={invalidSplitAmount(splitInstaPay, splitInstaPayMinor)}
                        onChange={(event) =>
                          setSplitDraft({ method: 'INSTAPAY', value: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <p className="v14-cart-split-summary" role="status">
                    {paymentAllocations !== null
                      ? 'Split matches the order total.'
                      : splitTotalMinor === null
                        ? 'Wait for the order total before splitting payment.'
                        : invalidSplitAmount(splitCash, splitCashMinor) ||
                            invalidSplitAmount(splitInstaPay, splitInstaPayMinor)
                          ? 'Enter a positive amount below the total, with up to two decimal places.'
                          : 'Enter either amount. The other is calculated automatically.'}
                  </p>
                </fieldset>
              )}

              <p className="v14-cart-hint">
                Pay {isDelivery ? 'on delivery' : 'at pickup'}. Nothing is paid online.
              </p>
            </section>
            {quoteReviewMinor !== null && (
              <section className="v14-cart-quote-review" aria-label="Updated order total">
                <h3>Review updated total</h3>
                <p>
                  The restaurant updated your total to {money(quoteReviewMinor / 100)}. Refresh and
                  confirm it before placing your order.
                </p>
                <button
                  type="button"
                  className="v14-cart-outline"
                  disabled={submitting}
                  onClick={() => void refreshMenu()}
                >
                  Refresh menu
                </button>
                <button
                  type="button"
                  className="v14-cart-primary"
                  disabled={
                    submitting ||
                    checkoutEstimate?.totalMinor !== quoteReviewMinor ||
                    hasUnpriceableCartItem ||
                    !hasAllowedFulfillment
                  }
                  onClick={() => {
                    setQuoteReviewMinor(null);
                    setRejectedCode(null);
                    setSubmissionStatus('idle');
                  }}
                >
                  Confirm updated total
                </button>
              </section>
            )}
            {alerts}
            {totals('Total')}
          </div>
        )}
      </div>
      {showRecovery && (
        <section
          className={`v14-cart-footer v14-cart-recovery${items.length > 0 ? ' v14-cart-recovery-with-actions' : ''}`}
          aria-label="Previous checkout recovery"
        >
          <p
            role={
              submissionStatus === 'error' && rejectedCode && !uncertainChanged ? 'status' : 'alert'
            }
            className="v14-cart-recovery-warning"
          >
            {recoveryMessage}
          </p>
          <div className="v14-cart-recovery-actions">
            <button
              type="button"
              className="v14-cart-primary"
              disabled={
                submitting ||
                !navigator.locks?.request ||
                externalCheckoutChanged ||
                invalidJournal ||
                pendingIdentityMismatch ||
                accountModeUnavailable
              }
              onClick={() => void sendAttempt(true)}
            >
              Retry previous order
            </button>
            <button
              type="button"
              className="v14-cart-recovery-clear"
              disabled={submitting || !navigator.locks?.request || externalCheckoutChanged}
              onClick={() => void handleClearCart()}
            >
              Clear previous attempt
            </button>
          </div>
        </section>
      )}
      {items.length > 0 && submissionStatus !== 'success' && (
        <div className={`v14-cart-footer${showRecovery ? ' v14-cart-recovery-navigation' : ''}`}>
          {submitting && (
            <p role="status" className="v14-cart-sending">
              Sending your order. Please wait up to 15 seconds.
            </p>
          )}
          {reviewing ? (
            <button
              className={
                showRecovery ? 'v14-cart-outline v14-cart-recovery-secondary' : 'v14-cart-primary'
              }
              onClick={openCheckout}
              disabled={checkoutBlocked}
            >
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
                className={
                  showRecovery ? 'v14-cart-outline v14-cart-recovery-secondary' : 'v14-cart-primary'
                }
                onClick={() => void handleCheckout()}
                disabled={isCheckoutDisabled}
              >
                {submitting ? 'Placing order…' : `Place order · ${displayTotal}`}
              </button>
            </div>
          )}
        </div>
      )}
      {editingProduct && (
        <ProductCustomizationDialog
          key={editingProduct.line.id}
          product={currentEditingProduct ?? editingProduct.product}
          extras={extrasByProduct[editingProduct.product.id] ?? []}
          categoryUnavailable={!currentEditingProduct?.is_active}
          initialItem={editingProduct.line}
          onClose={() => setEditingProduct(null)}
          onUpdate={commitProductEdit}
        />
      )}
    </dialog>
  );
}
