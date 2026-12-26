import { useEffect, useRef, useState } from 'react';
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
  const inventory = useInventory(shopId, { stocktake: false });
  const directory =
    inventory.workspaceQuery.data?.shopId === shopId ? inventory.workspaceQuery.data : undefined;
  const item = directory?.items.find((candidate) => candidate.id === createdId) ?? null;
  const handedOff = useRef(false);
  const inventoryReadDenied =
    inventory.workspaceQuery.error instanceof AdminApiError &&
    [401, 403].includes(inventory.workspaceQuery.error.status);
  const availableInPurchase =
    !inventoryReadDenied && item ? purchasingItems.some((entry) => entry.id === item.id) : false;
  useEffect(() => {
    if (!item || !availableInPurchase || handedOff.current) return;
    handedOff.current = true;
    onUse(item.id, item.unitLabel);
  }, [item, availableInPurchase, onUse]);
  if (inventory.workspaceQuery.isLoading) return <LoadingState title="Loading inventory items" />;
  if (!directory || inventoryReadDenied || (createdId && !item)) {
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
              Back to purchase
            </button>
          </>
        }
      />
    );
  }
  if (item) {
    return (
      <section
        className="admin-inventory-definition-editor admin-form-grid"
        aria-label="Saved inventory item"
      >
        <h2>{item.name}</h2>
        <p role="status">Item saved · {item.unitLabel}</p>
        {!availableInPurchase ? (
          <p>Refresh the purchase list before selecting the saved item.</p>
        ) : null}
        <div className="admin-actions">
          <button type="button" className="admin-secondary-button" onClick={onBack}>
            Back to purchase
          </button>
          <button
            type="button"
            className="admin-primary-button"
            disabled={availableInPurchase}
            onClick={onRefreshPurchasing}
          >
            {availableInPurchase ? 'Selecting item…' : 'Refresh purchase items'}
          </button>
        </div>
      </section>
    );
  }
  return (
    <>
      <InventoryDefinitionEditor
        item={null}
        existingItems={directory.items}
        pending={inventory.manageDefinition.isPending}
        closeLabel="Back to purchase"
        onClose={onBack}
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
            ? 'This item already exists. Return to the purchase and select it.'
            : 'Inventory change could not be confirmed. Retry without recreating a saved item.'}
        </p>
      ) : null}
    </>
  );
}
