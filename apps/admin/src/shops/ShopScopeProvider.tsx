import type { AdminSessionPrincipal, ShopScope } from '@tux/admin-contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type PropsWithChildren,
} from 'react';

/** Single active authorized restaurant; internal identities remain scoped. */
export function initialShopScope(principal: AdminSessionPrincipal): ShopScope {
  const active = !principal.shopSummaries?.length
    ? [...new Set(principal.shopIds)]
    : [
        ...new Set(
          principal.shopSummaries
            .filter((shop) => shop.active && principal.shopIds.includes(shop.id))
            .map((shop) => shop.id),
        ),
      ];
  return active.length === 1 ? { kind: 'shop', shopId: active[0]! } : { kind: 'unavailable' };
}

type ShopScopeContextValue = {
  scope: ShopScope;
  hasUnsavedDrafts(): boolean;
  registerUnsavedDraftGuard(isDirty: () => boolean): () => void;
  principal: AdminSessionPrincipal;
};

const ShopScopeContext = createContext<ShopScopeContextValue | null>(null);

export function ShopScopeProvider({
  principal,
  children,
}: PropsWithChildren<{ principal: AdminSessionPrincipal }>) {
  const scope = useMemo(() => initialShopScope(principal), [principal]);
  const dirtyGuards = useRef(new Set<() => boolean>());
  const hasUnsavedDrafts = useCallback(
    () => Array.from(dirtyGuards.current).some((isDirty) => isDirty()),
    [],
  );
  const registerUnsavedDraftGuard = useCallback((isDirty: () => boolean) => {
    dirtyGuards.current.add(isDirty);
    return () => {
      dirtyGuards.current.delete(isDirty);
    };
  }, []);
  const value = useMemo<ShopScopeContextValue>(
    () => ({
      scope,
      principal,
      hasUnsavedDrafts,
      registerUnsavedDraftGuard,
    }),
    [scope, principal, hasUnsavedDrafts, registerUnsavedDraftGuard],
  );
  return <ShopScopeContext.Provider value={value}>{children}</ShopScopeContext.Provider>;
}

export function useShopScope() {
  const value = useContext(ShopScopeContext);
  if (!value) throw new Error('useShopScope must be used within ShopScopeProvider');
  return value;
}

// A form opts in only while it actually holds unsaved, shop-specific edits.
// The guard is registered once; the ref keeps the latest dirty state without
// re-registering on every keystroke.
export function useUnsavedShopDraft(isDirty: boolean) {
  // Editors also render standalone in isolated component tests. The guard is
  // active only when the real authenticated shell provides shop context.
  const context = useContext(ShopScopeContext);
  const registerUnsavedDraftGuard = context?.registerUnsavedDraftGuard;
  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
  useEffect(() => {
    if (!registerUnsavedDraftGuard) return;
    return registerUnsavedDraftGuard(() => dirtyRef.current);
  }, [registerUnsavedDraftGuard]);
}
