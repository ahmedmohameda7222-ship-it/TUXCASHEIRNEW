import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { CHECKING_MENU_AVAILABILITY } from '@/lib/menu-presentation';
import { fetchPublicCatalog } from '@/lib/catalog-public';
import { MENU_REFRESH_TIMEOUT_MS, startMenuRefreshLifecycle } from './menuRefreshLifecycle';
import {
  projectPublishedCheckoutPolicy,
  type PublishedCheckoutPolicy,
} from '@/lib/published-checkout-policy';
import {
  projectPublicCatalog,
  type MenuExtraOption,
  type MenuModifier,
  type SupabaseProduct,
  type SupabaseSection,
} from './menuProjection';

export type {
  MenuExtraOption,
  MenuModifier,
  ProductSection,
  SupabaseProduct,
  SupabaseSection,
} from './menuProjection';

interface MenuContextValue {
  sections: SupabaseSection[];
  products: SupabaseProduct[];
  modifiersByProduct: Readonly<Record<string, readonly MenuModifier[]>>;
  extrasByProduct: Readonly<Record<string, readonly MenuExtraOption[]>>;
  comboBeveragesByProduct: Readonly<Record<string, readonly SupabaseProduct[]>>;
  shop: PublicCatalogShopV2 | null;
  checkoutPolicy: PublishedCheckoutPolicy | null;
  // Last verified display model only. The authority above must be present to submit.
  displayCheckoutPolicy: PublishedCheckoutPolicy | null;
  checkoutPolicyEpoch: number;
  loading: boolean;
  error: string | null;
  refreshMenu: () => Promise<void>;
  invalidateCheckoutPolicy: () => void;
}

const MenuContext = createContext<MenuContextValue | undefined>(undefined);

export function MenuProvider({ children }: { children: React.ReactNode }) {
  const [sections, setSections] = useState<SupabaseSection[]>([]);
  const [products, setProducts] = useState<SupabaseProduct[]>([]);
  const [modifiersByProduct, setModifiersByProduct] = useState<
    Readonly<Record<string, readonly MenuModifier[]>>
  >({});
  const [extrasByProduct, setExtrasByProduct] = useState<
    Readonly<Record<string, readonly MenuExtraOption[]>>
  >({});
  const [comboBeveragesByProduct, setComboBeveragesByProduct] = useState<
    Readonly<Record<string, readonly SupabaseProduct[]>>
  >({});
  const [shop, setShop] = useState<PublicCatalogShopV2 | null>(null);
  const [checkoutPolicy, setCheckoutPolicy] = useState<PublishedCheckoutPolicy | null>(null);
  const [displayCheckoutPolicy, setDisplayCheckoutPolicy] =
    useState<PublishedCheckoutPolicy | null>(null);
  const [checkoutPolicyEpoch, setCheckoutPolicyEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedSnapshotRef = useRef(false);
  const publishedRevision = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const pendingRef = useRef<Promise<void> | null>(null);
  const pendingWakeRef = useRef(false);
  const catchupRef = useRef(false);
  const queuedWakeRef = useRef(false);
  const lastReadAtRef = useRef(Number.NEGATIVE_INFINITY);
  const lastWakeAtRef = useRef(Number.NEGATIVE_INFINITY);

  const refreshMenu = useCallback(function refreshMenu(forWake = false): Promise<void> {
    if (navigator.onLine === false || document.hidden) return Promise.resolve();
    // A timer, focus event, and reconnect can arrive together. Never issue overlapping
    // reads or let an older response roll back a newly published menu.
    if (pendingRef.current) return pendingRef.current;

    const controller = new AbortController();
    controllerRef.current = controller;
    pendingWakeRef.current = forWake;
    lastReadAtRef.current = Date.now();
    let timedOut = false;
    const deadline = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, MENU_REFRESH_TIMEOUT_MS);
    if (!hasLoadedSnapshotRef.current) setLoading(true);

    const pending = (async () => {
      try {
        const snapshot = await fetchPublicCatalog(controller.signal);
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          navigator.onLine === false ||
          document.hidden
        )
          return;
        if (publishedRevision.current !== snapshot.revision) {
          publishedRevision.current = snapshot.revision;
          setCheckoutPolicyEpoch((value) => value + 1);
        }
        const projection = projectPublicCatalog(snapshot);
        setSections([...projection.sections]);
        setProducts([...projection.products]);
        setModifiersByProduct(projection.modifiersByProduct);
        setExtrasByProduct(projection.extrasByProduct);
        setComboBeveragesByProduct(projection.comboBeveragesByProduct);
        if (snapshot.schemaVersion === 2) {
          setShop(snapshot.shop);
          const policy = projectPublishedCheckoutPolicy(
            snapshot.ordering,
            import.meta.env.VITE_MENU_PUBLIC_DELIVERY_ENABLED === 'true',
          );
          setCheckoutPolicy(policy);
          setDisplayCheckoutPolicy(policy);
        } else {
          // V1 is browse-only. Do not invent checkout permissions.
          setShop(null);
          setCheckoutPolicy(null);
          setDisplayCheckoutPolicy(null);
        }
        hasLoadedSnapshotRef.current = true;
        setError(null);
      } catch (cause) {
        if ((controller.signal.aborted && !timedOut) || !mountedRef.current) return;
        // A later actual wake must be able to reverify even if the ordinary
        // interval just attempted a retry; do not debounce the recovery hint.
        catchupRef.current = true;
        console.error('Failed to refresh canonical public catalog', cause);
        // Keep a previously loaded catalog browsable during transient failures,
        // but never allow an order using an unverified old checkout policy.
        if (!hasLoadedSnapshotRef.current) {
          setSections([]);
          setProducts([]);
          setModifiersByProduct({});
          setExtrasByProduct({});
          setComboBeveragesByProduct({});
          setShop(null);
        }
        setCheckoutPolicy(null);
        setCheckoutPolicyEpoch((value) => value + 1);
        setError("We couldn't load the menu. Please try again.");
      } finally {
        window.clearTimeout(deadline);
        if ((!controller.signal.aborted || timedOut) && mountedRef.current) setLoading(false);
      }
    })();

    pendingRef.current = pending;
    void pending.then(() => {
      if (pendingRef.current === pending) {
        pendingRef.current = null;
        pendingWakeRef.current = false;
        controllerRef.current = null;
        if (
          queuedWakeRef.current &&
          mountedRef.current &&
          navigator.onLine !== false &&
          !document.hidden
        ) {
          queuedWakeRef.current = false;
          void refreshMenu(true);
        }
      }
    });
    return pending;
  }, []);

  // An authoritative rejection from the order endpoint supersedes a cached
  // catalog. Fence any read started before that rejection and reverify.
  const invalidateCheckoutPolicy = useCallback(() => {
    setCheckoutPolicy(null);
    setCheckoutPolicyEpoch((value) => value + 1);
    if (pendingRef.current) {
      queuedWakeRef.current = true;
      controllerRef.current?.abort();
    } else {
      void refreshMenu(true);
    }
  }, [refreshMenu]);

  useEffect(() => {
    mountedRef.current = true;
    void refreshMenu();

    const pause = (reason: 'hidden' | 'offline') => {
      catchupRef.current = true;
      queuedWakeRef.current = false;
      controllerRef.current?.abort();
      // Cached product cards and prices remain browsable, but no stale policy
      // can authorize checkout after a lost connection or hidden tab.
      setCheckoutPolicy(null);
      setCheckoutPolicyEpoch((value) => value + 1);
      if (reason === 'offline') {
        setError("You're offline. Reconnect to check menu and order availability.");
        setLoading(false);
      }
    };
    if (navigator.onLine === false) pause('offline');
    const stopRefresh = startMenuRefreshLifecycle(
      window,
      document,
      (reason) => {
        if (navigator.onLine === false) return;
        if (reason === 'interval') {
          void refreshMenu();
          return;
        }
        // Focus/visibility/online arrive together. A read which just began is
        // current unless an actual offline/hidden transition invalidated it.
        // A wake-triggered read is already checking the current foreground
        // epoch. Repeated focus/online hints must not restart it even if the
        // debounce elapsed. Real hidden/offline transitions set catchup and
        // still fence an obsolete response.
        if (
          !catchupRef.current &&
          pendingRef.current &&
          (pendingWakeRef.current || queuedWakeRef.current)
        )
          return;
        const now = Date.now();
        if (
          !catchupRef.current &&
          (now - lastWakeAtRef.current < 500 || now - lastReadAtRef.current < 500)
        )
          return;
        catchupRef.current = false;
        lastWakeAtRef.current = now;
        setCheckoutPolicy(null);
        setCheckoutPolicyEpoch((value) => value + 1);
        if (hasLoadedSnapshotRef.current) setError(CHECKING_MENU_AVAILABILITY);
        if (pendingRef.current) {
          // Never allow a pre-wake response to restore checkout. Abort it and
          // start exactly one fresh request after the old promise settles.
          queuedWakeRef.current = true;
          controllerRef.current?.abort();
        } else void refreshMenu(true);
      },
      pause,
    );

    return () => {
      mountedRef.current = false;
      stopRefresh();
      queuedWakeRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = null;
      pendingRef.current = null;
      pendingWakeRef.current = false;
    };
  }, [refreshMenu]);

  const value = useMemo(
    () => ({
      sections,
      products,
      modifiersByProduct,
      extrasByProduct,
      comboBeveragesByProduct,
      shop,
      checkoutPolicy,
      displayCheckoutPolicy,
      checkoutPolicyEpoch,
      loading,
      error,
      refreshMenu,
      invalidateCheckoutPolicy,
    }),
    [
      sections,
      products,
      modifiersByProduct,
      extrasByProduct,
      comboBeveragesByProduct,
      shop,
      checkoutPolicy,
      displayCheckoutPolicy,
      checkoutPolicyEpoch,
      loading,
      error,
      refreshMenu,
      invalidateCheckoutPolicy,
    ],
  );

  return <MenuContext.Provider value={value}>{children}</MenuContext.Provider>;
}

export function useMenu() {
  const context = useContext(MenuContext);
  if (!context) throw new Error('useMenu must be used within MenuProvider');
  return context;
}
