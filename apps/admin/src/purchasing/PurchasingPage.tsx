import './purchasing.css';
import '../inventory/inventory.css';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { AdminTabs } from '../components/navigation/AdminTabs';
import { useShopScope } from '../shops/ShopScopeProvider';
import { ReorderSuggestionsPage } from '../inventory/ReorderSuggestionsPage';
import { useInventory } from '../inventory/useInventory';
import { PurchaseInventoryItemEditor } from './PurchaseInventoryItemEditor';
import { PurchaseOrderPage } from './PurchaseOrderPage';
import { PurchaseOrdersPage } from './PurchaseOrdersPage';
import { ReceivePurchasePage } from './ReceivePurchasePage';
import { SuppliersPage } from './SuppliersPage';
import { usePurchasing } from './usePurchasing';
import { purchaseHistoryKey, usePurchaseHistory } from './usePurchaseHistory';

type ActionMode = 'receive' | 'return' | null;
type PurchasingSection = 'orders' | 'suppliers' | 'reorder';

function latestMutationError(
  mutations: readonly { error: unknown; submittedAt: number }[],
): unknown {
  let latest: { error: unknown; submittedAt: number } | null = null;
  for (const mutation of mutations) {
    if (mutation.submittedAt <= 0) continue;
    if (latest === null || mutation.submittedAt >= latest.submittedAt) latest = mutation;
  }
  return latest?.error ?? null;
}

function mutationErrorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  const code = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (code.includes('duplicate_supplier') || code.includes('supplier_name_conflict'))
    return 'A supplier with these details already exists.';
  if (code.includes('conflict') || code.includes('stale_purchase_order_version'))
    return 'This purchase order changed. Reload and try again.';
  if (code.includes('forbidden') || code.includes('permission'))
    return 'You do not have permission to complete this purchasing action.';
  return 'The purchasing action could not be completed. Reload and try again.';
}

export function PurchasingPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const selectedId = detailIdFromPath(location, '/purchasing');
  const purchasing = usePurchasing(shopId);
  const history = usePurchaseHistory(shopId, selectedId);
  const queryClient = useQueryClient();
  const workspace = purchasing.workspace.data;
  const mutationError = latestMutationError([
    purchasing.createSupplier,
    purchasing.manageSupplier,
    purchasing.createPurchaseOrder,
    purchasing.updatePurchaseOrder,
    purchasing.replaceDraftPurchaseOrderLines,
    purchasing.cancelPurchaseOrder,
    purchasing.orderPurchaseOrder,
    purchasing.receivePurchase,
    purchasing.returnPurchase,
  ]);
  const mutationErrorText = mutationErrorMessage(mutationError);
  const supplierErrorText = mutationErrorMessage(
    latestMutationError([purchasing.createSupplier, purchasing.manageSupplier]),
  );
  const [action, setAction] = useState<ActionMode>(null);
  const [section, setSection] = useState<PurchasingSection>('orders');
  const canViewInventory = principal.permissions.includes('inventory.view');
  const reorder = useInventory(shopId, null, {
    directory: false,
    stocktake: false,
    intelligence: canViewInventory && section === 'reorder' ? 'reorder' : false,
  });

  const selected = useMemo(
    () => workspace?.purchaseOrders.find((order) => order.id === selectedId) ?? null,
    [selectedId, workspace?.purchaseOrders],
  );

  // Match the approved desktop list + selected inspector. Keep phones/tablets
  // on the list until the operator explicitly chooses a purchase order.
  useEffect(() => {
    if (
      section !== 'orders' ||
      location !== '/purchasing' ||
      selectedId !== null ||
      !workspace?.purchaseOrders.length ||
      window.innerWidth <= 1150
    ) {
      return;
    }
    const first = [...workspace.purchaseOrders].sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
    )[0];
    if (first) navigate(detailPath('/purchasing', first.id), { replace: true });
  }, [location, navigate, section, selectedId, workspace?.purchaseOrders]);

  function closeActionAndRefreshHistory() {
    if (shopId && selectedId) {
      void queryClient.invalidateQueries({
        queryKey: purchaseHistoryKey(shopId, selectedId),
      });
    }
    setAction(null);
  }

  if (!shopId) {
    return (
      <PageScaffold
        eyebrow="Purchasing"
        title="Purchasing"
        description="Select a shop to manage suppliers and purchase orders."
      />
    );
  }
  if (purchasing.workspace.isLoading) {
    return (
      <PageScaffold
        eyebrow="Purchasing"
        title="Purchasing"
        description="Manage supplier purchasing for this shop."
      >
        <LoadingState title="Loading purchasing" />
      </PageScaffold>
    );
  }
  if (purchasing.workspace.isError || !workspace) {
    return (
      <PageScaffold
        eyebrow="Purchasing"
        title="Purchasing"
        description="Manage supplier purchasing for this shop."
      >
        <ErrorState
          title="Purchasing could not be loaded"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void purchasing.workspace.refetch()}
            >
              Retry
            </button>
          }
        />
      </PageScaffold>
    );
  }

  const canManage = principal.permissions.includes('purchasing.manage');
  const canManageLifecycle =
    canManage && (principal.role === 'OWNER' || principal.role === 'ADMIN');
  const canReceive = principal.permissions.includes('purchasing.receive');

  return (
    <PageScaffold
      eyebrow="Supplier purchasing"
      title="Purchasing"
      description="Create purchase orders, receive deliveries and record supplier returns."
    >
      {mutationErrorText && !(section === 'suppliers' && supplierErrorText) ? (
        <p className="admin-inventory-note" role="alert">
          {mutationErrorText}
        </p>
      ) : null}
      <ResponsiveMasterDetail
        className={
          section !== 'orders' ? 'admin-purchasing-master is-suppliers' : 'admin-purchasing-master'
        }
        listLabel="Purchasing"
        detailLabel="Purchase order detail"
        detailActive={section === 'orders' && selectedId !== null}
        backHref="/purchasing"
        list={
          <AdminTabs<PurchasingSection>
            label="Purchasing sections"
            value={section}
            onChange={(nextSection) => {
              setSection(nextSection);
              if (nextSection !== 'orders') {
                navigate('/purchasing');
                setAction(null);
              }
            }}
            tabs={[
              {
                id: 'orders',
                label: 'Purchase orders',
                content: (
                  <PurchaseOrdersPage
                    purchaseOrders={workspace.purchaseOrders}
                    suppliers={workspace.suppliers}
                    inventoryItems={workspace.inventoryItems}
                    selectedId={selectedId}
                    canManage={canManage}
                    pending={purchasing.createPurchaseOrder.isPending}
                    {...(canManage && principal.permissions.includes('inventory.view')
                      ? {
                          renderAddItem: (
                            onUse: (id: string, baseUnit: string) => void,
                            onBack: () => void,
                          ) => (
                            <PurchaseInventoryItemEditor
                              shopId={shopId}
                              onUse={onUse}
                              onBack={onBack}
                              purchasingItems={workspace.inventoryItems}
                              onRefreshPurchasing={() => void purchasing.workspace.refetch()}
                            />
                          ),
                        }
                      : {})}
                    onSelect={(id) => {
                      navigate(detailPath('/purchasing', id));
                      setAction(null);
                    }}
                    onCreate={(input, onSuccess) =>
                      purchasing.createPurchaseOrder.mutate(input, { onSuccess })
                    }
                  />
                ),
              },
              {
                id: 'suppliers',
                label: 'Suppliers',
                content: (
                  <SuppliersPage
                    supplierError={supplierErrorText}
                    onClearSupplierError={() => {
                      purchasing.createSupplier.reset();
                      purchasing.manageSupplier.reset();
                    }}
                    suppliers={workspace.suppliers}
                    canManage={canManage}
                    canManageLifecycle={canManageLifecycle}
                    pending={
                      purchasing.createSupplier.isPending || purchasing.manageSupplier.isPending
                    }
                    onCreate={(input, onSuccess) =>
                      purchasing.createSupplier.mutate(input, { onSuccess })
                    }
                    onManage={(input, onSuccess) =>
                      purchasing.manageSupplier.mutate(input, { onSuccess })
                    }
                  />
                ),
              },
              ...(canViewInventory
                ? [
                    {
                      id: 'reorder' as const,
                      label: 'Reorder suggestions',
                      content: reorder.intelligenceQuery.isLoading ? (
                        <LoadingState title="Loading reorder suggestions" />
                      ) : reorder.intelligenceQuery.isError || !reorder.intelligenceQuery.data ? (
                        <ErrorState
                          title="Reorder suggestions unavailable"
                          action={
                            <button
                              type="button"
                              className="admin-secondary-button"
                              onClick={() => void reorder.intelligenceQuery.refetch()}
                            >
                              Retry
                            </button>
                          }
                        />
                      ) : (
                        <>
                          {reorder.updateReplenishment.isError ? (
                            <p role="alert" className="admin-inline-error">
                              {mutationErrorMessage(reorder.updateReplenishment.error)}
                            </p>
                          ) : null}
                          <ReorderSuggestionsPage
                            suggestions={reorder.intelligenceQuery.data.reorderSuggestions}
                            canManage={canManage}
                            saving={reorder.updateReplenishment.isPending}
                            onBack={() => setSection('orders')}
                            onSave={(inventoryItemId, input) =>
                              reorder.updateReplenishment.mutate({ inventoryItemId, ...input })
                            }
                          />
                        </>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        }
        detail={
          selected ? (
            <>
              <PurchaseOrderPage
                order={selected}
                history={history.data?.purchaseOrderId === selected.id ? history.data : null}
                historyPending={history.isLoading}
                historyError={history.isError}
                onRetryHistory={() => void history.refetch()}
                canManage={canManage}
                canReceive={canReceive}
                cancelling={purchasing.cancelPurchaseOrder.isPending}
                onCancel={() =>
                  purchasing.cancelPurchaseOrder.mutate({
                    purchaseOrderId: selected.id,
                    expectedVersion: selected.version,
                  })
                }
                ordering={purchasing.orderPurchaseOrder.isPending}
                updating={purchasing.updatePurchaseOrder.isPending}
                inventoryItems={workspace.inventoryItems}
                replacing={purchasing.replaceDraftPurchaseOrderLines.isPending}
                onReplaceLines={(lines, onSuccess) =>
                  purchasing.replaceDraftPurchaseOrderLines.mutate(
                    {
                      purchaseOrderId: selected.id,
                      expectedVersion: selected.version,
                      lines,
                    },
                    { onSuccess },
                  )
                }
                onUpdate={(input, onSuccess) =>
                  purchasing.updatePurchaseOrder.mutate(
                    {
                      purchaseOrderId: selected.id,
                      expectedVersion: selected.version,
                      ...input,
                    },
                    { onSuccess },
                  )
                }
                onOrder={() =>
                  purchasing.orderPurchaseOrder.mutate({
                    purchaseOrderId: selected.id,
                    expectedVersion: selected.version,
                  })
                }
                onReceive={() => setAction('receive')}
                onReturn={() => setAction('return')}
              />
              {action ? (
                <ReceivePurchasePage
                  order={selected}
                  mode={action}
                  pending={
                    action === 'receive'
                      ? purchasing.receivePurchase.isPending
                      : purchasing.returnPurchase.isPending
                  }
                  onCancel={() => setAction(null)}
                  onReceive={(input) =>
                    purchasing.receivePurchase.mutate(
                      { purchaseOrderId: selected.id, ...input },
                      { onSuccess: closeActionAndRefreshHistory },
                    )
                  }
                  onReturn={(input) =>
                    purchasing.returnPurchase.mutate(
                      { purchaseOrderId: selected.id, ...input },
                      { onSuccess: closeActionAndRefreshHistory },
                    )
                  }
                />
              ) : null}
            </>
          ) : (
            <ErrorState
              title="Purchase order unavailable"
              description="This purchase order may not exist or may not be available in your current shop scope."
            />
          )
        }
        emptyDetail={
          <EmptyState
            title="Select a purchase order"
            description="Review supplier, quantities, receiving progress and returns."
          />
        }
      />
    </PageScaffold>
  );
}
