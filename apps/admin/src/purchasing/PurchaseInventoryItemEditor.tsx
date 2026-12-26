import { useState } from 'react';
import type { AdminPurchasingInventoryItem } from '@tux/admin-contracts';
import { AdminApiError } from '../lib/adminApi';
import { InventoryDefinitionEditor } from '../inventory/InventoryDefinitionEditor';
import { useInventory } from '../inventory/useInventory';
import { ErrorState, LoadingState } from '../components/feedback/AdminStates';
import '../inventory/inventory.css';

/** The Purchasing form edits the canonical Inventory definition, never its own copy. */
export function PurchaseInventoryItemEditor({
  shopId,
  onUse,
  onBack,
  purchasingItems,
  onRefreshPurchasing,
}: {
  shopId: string;
  onUse(id: string, baseUnit: string): void;
  onBack(): void;
  purchasingItems: readonly AdminPurchasingInventoryItem[];
  onRefreshPurchasing(): void;
}) {
  const [createdId, setCreatedId] = useState<string | null>(null);
  const inventory = useInventory(shopId, null, { stocktake: false });
  const directory = inventory.workspaceQuery.data;
  const item = directory?.items.find((candidate) => candidate.id === createdId) ?? null;
  if (inventory.workspaceQuery.isLoading) return <LoadingState title="Loading inventory items" />;
  if (
    !directory ||
    (inventory.workspaceQuery.error instanceof AdminApiError &&
      [401, 403].includes(inventory.workspaceQuery.error.status)) ||
    (createdId && !item)
  ) {
    return (
      <ErrorState
        title={createdId ? 'Created item is not yet available' : 'Inventory items unavailable'}
        description={
          createdId
            ? 'Retry loading this saved item; do not create it again.'
            : 'Retry the inventory read before creating an item.'
        }
        action={
          <>
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => void inventory.workspaceQuery.refetch()}
            >
              Retry
            </button>
            <button type="button" className="admin-secondary-button" onClick={onBack}>
              Back to purchase order
            </button>
          </>
        }
      />
    );
  }
  const availableInPurchase = item ? purchasingItems.some((entry) => entry.id === item.id) : true;
  return (
    <>
      {item && !availableInPurchase ? (
        <p role="status" className="admin-inventory-note">
          Item saved. Refresh the purchasing list before selecting it.{' '}
          <button className="admin-secondary-button" type="button" onClick={onRefreshPurchasing}>
            Refresh purchase items
          </button>{' '}
          <button type="button" className="admin-secondary-button" onClick={onBack}>
            Back to purchase order
          </button>
        </p>
      ) : null}
      <InventoryDefinitionEditor
        key={createdId ?? 'new'}
        item={item}
        purchaseUnitsOnly={item !== null}
        existingItems={directory.items}
        pending={inventory.manageDefinition.isPending}
        closeLabel={
          item
            ? availableInPurchase
              ? 'Use item'
              : 'Refresh purchase items'
            : 'Back to purchase order'
        }
        onClose={() =>
          item
            ? availableInPurchase
              ? onUse(item.id, item.unitLabel)
              : onRefreshPurchasing()
            : onBack()
        }
        onCreated={setCreatedId}
        onCommand={(input, onSuccess) =>
          inventory.manageDefinition.mutate(input, {
            onSuccess: (result) => {
              if (result.ok) onSuccess(result.entityId, result.version);
            },
          })
        }
      />
      {inventory.manageDefinition.isError ? (
        <p role="alert" className="admin-inline-error">
          {String(inventory.manageDefinition.error).includes('inventory_name_conflict')
            ? 'This item already exists. Return to the purchase order and select it.'
            : 'Inventory change could not be confirmed. Retry without recreating a saved item.'}
        </p>
      ) : null}
    </>
  );
}
