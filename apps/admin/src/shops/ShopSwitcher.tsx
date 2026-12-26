import { useState } from 'react';
import type { AdminShopIdentitySummary, ShopScope } from '@tux/admin-contracts';

import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { activeShopIds, useShopScope } from './ShopScopeProvider';

function scopeValue(scope: ShopScope): string {
  return scope.kind === 'all-shops' ? '__all__' : scope.shopId;
}

function shopOptionLabel(shop: AdminShopIdentitySummary | undefined): string {
  if (!shop) return 'Shop unavailable';
  if (shop.temporaryClosed) return `${shop.name} · Temporarily closed`;
  return shop.name;
}

export function ShopSwitcher() {
  const { principal, scope, setScope, hasUnsavedDrafts } = useShopScope();
  const [pendingScope, setPendingScope] = useState<ShopScope | null>(null);
  const [selectionRevision, setSelectionRevision] = useState(0);

  // Only the authenticated principal provides display names. Never re-query
  // Settings or accept a label for a shop outside principal.shopIds.
  const authorizedMetadata = new Map(
    (principal.shopSummaries ?? [])
      .filter((shop) => principal.shopIds.includes(shop.id))
      .map((shop) => [shop.id, shop]),
  );
  const activeIds = activeShopIds(principal);
  if (activeIds.length === 0 || (activeIds.length <= 1 && principal.role !== 'OWNER')) return null;

  return (
    <>
      <label className="shop-switcher">
        <span>Shop</span>
        <select
          key={selectionRevision}
          value={scopeValue(scope)}
          onChange={(event) => {
            const nextScope: ShopScope =
              event.currentTarget.value === '__all__'
                ? { kind: 'all-shops' }
                : { kind: 'shop', shopId: event.currentTarget.value };
            if (hasUnsavedDrafts()) {
              // Updating pendingScope re-renders this controlled select with the current
              // authorized scope. Do not imperatively set .value: React's input value
              // tracker can swallow a second change after "Keep editing".
              setPendingScope(nextScope);
              return;
            }
            setScope(nextScope);
          }}
        >
          {principal.role === 'OWNER' && activeIds.length > 1 ? (
            <option value="__all__">All Shops</option>
          ) : null}
          {activeIds.map((shopId) => {
            const label = shopOptionLabel(authorizedMetadata.get(shopId));
            return (
              <option key={shopId} value={shopId}>
                {label}
              </option>
            );
          })}
        </select>
      </label>
      <ConfirmationDialog
        open={pendingScope !== null}
        title="Discard unsaved changes?"
        description="You have unsaved changes in this shop. Switching shops will discard these edits."
        confirmLabel="Discard and switch"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          if (pendingScope) setScope(pendingScope, { discardUnsavedDrafts: true });
          setPendingScope(null);
        }}
        onOpenChange={(open) => {
          if (!open) {
            setPendingScope(null);
            // React's select value tracker can otherwise retain the attempted
            // option after cancel and swallow the next identical change event.
            // Remount the select at the authorized scope instead of trusting DOM state.
            setSelectionRevision((revision) => revision + 1);
          }
        }}
      />
    </>
  );
}
