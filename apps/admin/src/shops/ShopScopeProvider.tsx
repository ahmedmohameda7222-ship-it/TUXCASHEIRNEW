import type { AdminSessionPrincipal, ShopScope } from '@tux/admin-contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';

/** Presentation scope only. The principal retains every historically authorized ID. */
export function activeShopIds(principal: AdminSessionPrincipal): string[] {
  if (!principal.shopSummaries) return principal.shopIds;
  const active = new Set(
    principal.shopSummaries.filter((shop) => shop.active).map((shop) => shop.id),
  );
  return principal.shopIds.filter((id) => active.has(id));
}

export function initialShopScope(principal: AdminSessionPrincipal): ShopScope {
  const firstShop = activeShopIds(principal)[0];
  if (!firstShop) {
    if (principal.role === 'OWNER') return { kind: 'all-shops' };
    throw new Error('no_authorized_shop');
  }
  return { kind: 'shop', shopId: firstShop };
}

export function validateShopScope(principal: AdminSessionPrincipal, scope: ShopScope): ShopScope {
  if (scope.kind === 'all-shops') {
    if (principal.role !== 'OWNER') throw new Error('all_shops_forbidden');
    return scope;
  }
  if (!principal.shopIds.includes(scope.shopId)) throw new Error('shop_forbidden');
  return scope;
}

export function reconcileShopScope(principal: AdminSessionPrincipal, scope: ShopScope): ShopScope {
  const active = activeShopIds(principal);
  if (scope.kind === 'shop' && active.includes(scope.shopId)) return scope;
  if (scope.kind === 'all-shops' && principal.role === 'OWNER' && active.length !== 1) return scope;
  return initialShopScope(principal);
}

export function requireConcreteShop(scope: ShopScope): string {
  if (scope.kind !== 'shop') throw new Error('concrete_shop_required');
  return scope.shopId;
}

type ShopScopeContextValue = {
  scope: ShopScope;
  setScope(scope: ShopScope, options?: { discardUnsavedDrafts?: boolean }): boolean;
  hasUnsavedDrafts(): boolean;
  registerUnsavedDraftGuard(isDirty: () => boolean): () => void;
  principal: AdminSessionPrincipal;
};

const ShopScopeContext = createContext<ShopScopeContextValue | null>(null);

export function ShopScopeProvider({
  principal,
  children,
}: PropsWithChildren<{ principal: AdminSessionPrincipal }>) {
  const [rawScope, setRawScope] = useState<ShopScope>(() => initialShopScope(principal));
  const scope = reconcileShopScope(principal, rawScope);
  useEffect(() => {
    if (scope !== rawScope) setRawScope(scope);
  }, [scope, rawScope]);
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
      setScope(next, options) {
        const validated = validateShopScope(principal, next);
        // Normal working scope cannot select an archived shop or an aggregate over
        // the only active shop. Historical authorization is still unchanged.
        if (validated.kind === 'shop' && !activeShopIds(principal).includes(validated.shopId))
          return false;
        if (validated.kind === 'all-shops' && activeShopIds(principal).length < 2) return false;
        if (
          validated.kind === scope.kind &&
          (validated.kind === 'all-shops' ||
            (scope.kind === 'shop' && validated.shopId === scope.shopId))
        ) {
          return true;
        }
        if (!options?.discardUnsavedDrafts && hasUnsavedDrafts()) return false;
        setRawScope(validated);
        return true;
      },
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
