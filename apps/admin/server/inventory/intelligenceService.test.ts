import { describe, expect, it, vi } from 'vitest';

import type { AdminInventoryItem } from '@tux/admin-contracts';
import type { AdminSupabaseClient } from '../supabaseAdmin';
import { loadInventoryIntelligence, updateReplenishmentPolicy } from './intelligenceService';

const item: AdminInventoryItem = {
  id: 'item-1',
  name: 'Beef',
  unitLabel: 'kg',
  trackingMode: 'RECIPE_TRACKED',
  active: true,
  definitionVersion: 1,
  lowStockThresholdMicros: null,
  conversions: [],
  onHandMicros: 6_000,
  reservedMicros: 0,
  availableMicros: 6_000,
  weightedUnitCostMinor: 100,
  history: [],
};

describe('inventory intelligence purchasing integration', () => {
  it('counts only the unreceived remainder of open purchase orders as incoming stock', async () => {
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_replenishment_settings') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [
              {
                inventory_item_id: 'item-1',
                par_level_base: 15_000,
                reorder_point_base: 10_000,
                preferred_supplier_id: 'supplier-1',
                preferred_purchase_unit: 'case',
                lead_time_days: 3,
                minimum_order_quantity_base: null,
                order_multiple_base: null,
                version: 4,
              },
            ]
          : [];
      }
      if (table === 'purchase_orders') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [
              { id: 'po-open', status: 'PARTIALLY_RECEIVED' },
              { id: 'po-draft', status: 'DRAFT' },
              { id: 'po-closed', status: 'RECEIVED' },
            ]
          : [];
      }
      if (table === 'purchase_order_lines') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [
              {
                purchase_order_id: 'po-open',
                inventory_item_id: 'item-1',
                ordered_base_micros: 5_000,
                received_base_micros: 2_000,
              },
              {
                purchase_order_id: 'po-draft',
                inventory_item_id: 'item-1',
                ordered_base_micros: 9_000,
                received_base_micros: 0,
              },
              {
                purchase_order_id: 'po-closed',
                inventory_item_id: 'item-1',
                ordered_base_micros: 8_000,
                received_base_micros: 8_000,
              },
            ]
          : [];
      }
      if (table === 'inventory_movements') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error(`unexpected table: ${table}`);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [{ ...item, lowStockThresholdMicros: 9_000 }],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.reorderSuggestions).toHaveLength(1);
    expect(result.reorderSuggestions[0]).toMatchObject({
      inventoryItemId: 'item-1',
      incomingMicros: 3_000,
      reorderPointMicros: 9_000,
      suggestedOrderMicros: 6_000,
    });
  });

  it('never changes on-hand or available stock when a PO is merely ordered', async () => {
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [{ id: 'po-open', status: 'ORDERED' }]
          : [];
      }
      if (table === 'purchase_order_lines') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [
              {
                purchase_order_id: 'po-open',
                inventory_item_id: 'item-1',
                ordered_base_micros: 20_000,
                received_base_micros: 0,
              },
            ]
          : [];
      }
      if (table === 'inventory_movements') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error(`unexpected table: ${table}`);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
    );

    expect(result.reorderSuggestions[0]).toMatchObject({
      availableMicros: 6_000,
      incomingMicros: 20_000,
    });
    expect(item).toMatchObject({
      onHandMicros: 6_000,
      availableMicros: 6_000,
    });
  });

  it('counts prepared cancellations but not unprepared cancellations as theoretical usage', async () => {
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_movements') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [
              {
                inventory_item_id: 'item-1',
                movement_type: 'ORDER_CONSUMPTION',
                quantity_delta_micros: -4_000,
                order_id: 'order-prepared-cancelled',
              },
              {
                inventory_item_id: 'item-1',
                movement_type: 'ORDER_CONSUMPTION',
                quantity_delta_micros: -3_000,
                order_id: 'order-unprepared-cancelled',
              },
            ]
          : [];
      }
      if (table === 'orders') {
        expect(query?.get('select')).toContain('cancellation_food_prepared');
        const ids = query?.get('id') ?? '';
        return [
          {
            id: 'order-prepared-cancelled',
            status: 'CANCELLED',
            cancellation_food_prepared: true,
          },
          {
            id: 'order-unprepared-cancelled',
            status: 'CANCELLED',
            cancellation_food_prepared: false,
          },
        ].filter((row) => ids.includes(row.id));
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.variances).toContainEqual(
      expect.objectContaining({
        inventoryItemId: 'item-1',
        actualUsageMicros: 7_000,
        theoreticalUsageMicros: 4_000,
        varianceMicros: 3_000,
      }),
    );
  });

  it('includes bulk consumption and its undo in actual usage', async () => {
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_movements') {
        if (Number(query?.get('offset') ?? '0') !== 0) return [];
        return [
          {
            inventory_item_id: 'item-1',
            movement_type: 'BULK_UNIT_FINISHED',
            quantity_delta_micros: -5_000,
            order_id: null,
          },
          {
            inventory_item_id: 'item-1',
            movement_type: 'UNDO_BULK_UNIT_FINISHED',
            quantity_delta_micros: 2_000,
            order_id: null,
          },
        ];
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [{ ...item, trackingMode: 'BULK_MANUAL' }],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.variances).toContainEqual(
      expect.objectContaining({
        inventoryItemId: 'item-1',
        actualUsageMicros: 3_000,
        theoreticalUsageMicros: 0,
      }),
    );
  });

  it('aggregates every movement in the reporting window beyond the first 10,000 rows', async () => {
    const firstPage = Array.from({ length: 10_000 }, () => ({
      inventory_item_id: 'item-1',
      movement_type: 'WASTE',
      quantity_delta_micros: -1,
      order_id: null,
    }));
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_movements') {
        const offset = Number(query?.get('offset') ?? '0');
        return offset === 0
          ? firstPage
          : offset === 10_000
            ? [
                {
                  inventory_item_id: 'item-1',
                  movement_type: 'WASTE',
                  quantity_delta_micros: -100,
                  order_id: null,
                },
              ]
            : [];
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.variances[0]).toMatchObject({
      inventoryItemId: 'item-1',
      actualUsageMicros: 10_100,
    });
    const movementOffsets = select.mock.calls
      .filter(([table]) => table === 'inventory_movements')
      .map(([, query]) => query?.get('offset'));
    expect(movementOffsets).toEqual(['0', '10000', '10001']);
  });
  it('continues paging when PostgREST returns fewer rows than the requested limit', async () => {
    const allMovements = Array.from({ length: 1_250 }, (_, index) => ({
      inventory_item_id: 'item-1',
      movement_type: 'WASTE',
      quantity_delta_micros: -1,
      order_id: null,
      index,
    }));
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_movements') {
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        const effectiveCap = Math.min(requested, 1_000);
        return allMovements.slice(offset, offset + effectiveCap);
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.variances[0]).toMatchObject({
      inventoryItemId: 'item-1',
      actualUsageMicros: 1_250,
    });
  });

  it('batches order-status lookups instead of creating one unbounded in-list request', async () => {
    const movements = Array.from({ length: 250 }, (_, index) => ({
      inventory_item_id: 'item-1',
      movement_type: 'ORDER_CONSUMPTION',
      quantity_delta_micros: -1,
      order_id: `order-${index.toString().padStart(3, '0')}`,
    }));
    const orderQueries: URLSearchParams[] = [];
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_movements') {
        return Number(query?.get('offset') ?? '0') === 0 ? movements : [];
      }
      if (table === 'orders') {
        const ids = (query?.get('id') ?? '')
          .replace(/^in\.\(/, '')
          .replace(/\)$/, '')
          .split(',');
        if (ids.length > 100) throw new Error('order status request too large');
        orderQueries.push(query!);
        return ids.filter(Boolean).map((id) => ({ id, status: 'DONE' }));
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      throw new Error('unexpected table: ' + table);
    });

    await expect(
      loadInventoryIntelligence(
        { select } as unknown as AdminSupabaseClient,
        'shop-a',
        [item],
        Date.parse('2026-09-19T06:00:00.000Z'),
      ),
    ).resolves.toBeDefined();

    expect(orderQueries.length).toBeGreaterThan(1);
  });

  it('pages open purchase orders and batches their lines under PostgREST caps', async () => {
    const purchaseOrders = Array.from({ length: 1_250 }, (_, index) => ({
      id: `po-${index.toString().padStart(4, '0')}`,
      status: 'ORDERED',
    }));
    const lineQueries: URLSearchParams[] = [];
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'purchase_orders') {
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return purchaseOrders.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'purchase_order_lines') {
        const ids = (query?.get('purchase_order_id') ?? '')
          .replace(/^in\.\(/, '')
          .replace(/\)$/, '')
          .split(',')
          .filter(Boolean);
        if (ids.length > 100) throw new Error('purchase order line request too large');
        lineQueries.push(query!);
        const offset = Number(query?.get('offset') ?? '0');
        const rows = ids.map((id) => ({
          purchase_order_id: id,
          inventory_item_id: 'item-1',
          ordered_base_micros: 1,
          received_base_micros: 0,
        }));
        return rows.slice(offset, offset + 100);
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'inventory_movements') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.reorderSuggestions[0]?.incomingMicros).toBe(1_250);
    expect(lineQueries.length).toBeGreaterThan(12);
  });

  it('never estimates a margin from only the known subset of an incomplete recipe', async () => {
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (Number(query?.get('offset') ?? '0') > 0) return [];
      if (table === 'recipe_lines')
        return [
          { product_id: 'product-1', inventory_item_id: item.id, quantity_micros: 1_000_000 },
          { product_id: 'product-1', inventory_item_id: 'uncosted', quantity_micros: 1_000_000 },
        ];
      if (table === 'products')
        return [{ id: 'product-1', name: 'Burger', price_minor: 1000, active: true }];
      return [];
    });
    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item, { ...item, id: 'uncosted', weightedUnitCostMinor: null }],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );
    expect(result.marginAlerts).toHaveLength(0);
  });
  it('pages every recipe line before computing food-cost margin alerts', async () => {
    const recipeLines = Array.from({ length: 1_250 }, () => ({
      product_id: 'product-1',
      inventory_item_id: 'item-1',
      quantity_micros: 1_000_000,
    }));
    const recipeQueries: URLSearchParams[] = [];
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'recipe_lines') {
        recipeQueries.push(query!);
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return recipeLines.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'products') {
        return Number(query?.get('offset') ?? '0') === 0
          ? [{ id: 'product-1', name: 'Burger', price_minor: 1_000_000, active: true }]
          : [];
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'inventory_movements') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.marginAlerts[0]?.recipeCostMinor).toBe(125_000);
    expect(recipeQueries.map((query) => query.get('offset'))).toEqual(['0', '1000', '1250']);
  });

  it('pages replenishment settings before building large-catalog reorder suggestions', async () => {
    const items = Array.from({ length: 1_250 }, (_, index) => ({
      ...item,
      id: `item-${index}`,
      name: `Item ${index}`,
    }));
    const settings = items.map((entry, index) => ({
      inventory_item_id: entry.id,
      par_level_base: 15_000,
      reorder_point_base: 7_000,
      preferred_supplier_id: `supplier-${index}`,
      preferred_purchase_unit: 'case',
      lead_time_days: 3,
      minimum_order_quantity_base: null,
      order_multiple_base: null,
      version: index + 1,
    }));
    const queries: URLSearchParams[] = [];
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'inventory_replenishment_settings') {
        queries.push(query!);
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return settings.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'inventory_movements') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'products') return [];
      if (table === 'recipe_lines') return [];
      if (table === 'inventory_margin_settings') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      items,
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(
      result.reorderSuggestions.find((row) => row.inventoryItemId === 'item-1249'),
    ).toMatchObject({
      parLevelMicros: 15_000,
      preferredSupplierId: 'supplier-1249',
      version: 1_250,
    });
    expect(queries.map((query) => query.get('offset'))).toEqual(['0', '1000', '1250']);
  });

  it('pages active products before computing large-catalog margin alerts', async () => {
    const products = Array.from({ length: 1_250 }, (_, index) => ({
      id: `product-${index}`,
      name: `Product ${index}`,
      price_minor: 1_000,
      active: true,
    }));
    const recipes = products.map((product) => ({
      product_id: product.id,
      inventory_item_id: 'item-1',
      quantity_micros: 1_000_000,
    }));
    const marginSettings = products.map((product) => ({
      product_id: product.id,
      target_food_cost_percent: 20,
      alert_food_cost_percent: 25,
    }));
    const productQueries: URLSearchParams[] = [];
    const marginQueries: URLSearchParams[] = [];
    const select = vi.fn(async (table: string, query?: URLSearchParams) => {
      if (table === 'products') {
        productQueries.push(query!);
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return products.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'recipe_lines') {
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return recipes.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'inventory_margin_settings') {
        marginQueries.push(query!);
        const offset = Number(query?.get('offset') ?? '0');
        const requested = Number(query?.get('limit') ?? '10000');
        return marginSettings.slice(offset, offset + Math.min(requested, 1_000));
      }
      if (table === 'inventory_replenishment_settings') return [];
      if (table === 'inventory_movements') return [];
      if (table === 'purchase_orders') return [];
      if (table === 'orders') return [];
      throw new Error('unexpected table: ' + table);
    });

    const result = await loadInventoryIntelligence(
      { select } as unknown as AdminSupabaseClient,
      'shop-a',
      [item],
      Date.parse('2026-09-19T06:00:00.000Z'),
    );

    expect(result.marginAlerts).toHaveLength(1_250);
    expect(result.marginAlerts.find((row) => row.productId === 'product-1249')).toMatchObject({
      targetFoodCostPercent: 20,
      alertThresholdPercent: 25,
    });
    expect(productQueries.map((query) => query.get('offset'))).toEqual(['0', '1000', '1250']);
    expect(marginQueries.map((query) => query.get('offset'))).toEqual(['0', '1000', '1250']);
  });

  it('uses the client-observed replenishment version as the compare-and-swap guard', async () => {
    const update = vi.fn(async (table: string, query: URLSearchParams) => {
      void table;
      void query;
      return [];
    });
    const client = {
      select: vi.fn(async (table: string) => {
        if (table === 'inventory_items') return [{ id: 'item-1' }];
        if (table === 'inventory_replenishment_settings') return [{ version: 4 }];
        throw new Error('unexpected table: ' + table);
      }),
      update,
      insert: vi.fn(),
    } as unknown as AdminSupabaseClient;
    const input = {
      employeeId: 'employee-1',
      shopId: 'shop-a',
      inventoryItemId: 'item-1',
      expectedVersion: 3,
      parLevelMicros: 10_000,
      reorderPointMicros: 5_000,
      preferredPurchaseUnit: 'case',
      leadTimeDays: 2,
      minimumOrderMicros: null,
      orderMultipleMicros: null,
    };

    await expect(updateReplenishmentPolicy(client, input)).rejects.toThrow(
      /inventory_replenishment_conflict/,
    );

    const query = update.mock.calls[0]?.[1];
    expect(query?.get('version')).toBe('eq.3');
  });

  it('rejects replenishment writes when the inventory item belongs to another shop', async () => {
    const insert = vi.fn(async () => []);
    const update = vi.fn(async () => []);
    const client = {
      select: vi.fn(async (table: string) => {
        if (table === 'inventory_items') return [];
        if (table === 'inventory_replenishment_settings') return [];
        throw new Error('unexpected table: ' + table);
      }),
      insert,
      update,
    } as unknown as AdminSupabaseClient;
    const input = {
      employeeId: 'employee-1',
      shopId: 'shop-a',
      inventoryItemId: 'item-from-shop-b',
      expectedVersion: 0,
      parLevelMicros: 10_000,
      reorderPointMicros: 5_000,
      preferredPurchaseUnit: null,
      leadTimeDays: 2,
      minimumOrderMicros: null,
      orderMultipleMicros: null,
    };

    await expect(updateReplenishmentPolicy(client, input)).rejects.toThrow(
      /inventory_replenishment_item_not_found/,
    );
    expect(insert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

it('reorder reads no period movements, products, recipes or margin settings', async () => {
  const select = vi.fn<(table: string) => Promise<never[]>>(async () => []);
  const result = await loadInventoryIntelligence(
    { select } as unknown as AdminSupabaseClient,
    'shop',
    [item],
    Date.now(),
    'reorder',
  );
  expect(select.mock.calls.map(([table]) => table).sort()).toEqual([
    'inventory_replenishment_settings',
    'purchase_orders',
  ]);
  expect(result.reorderSuggestions).toHaveLength(1);
  expect(result.variances).toEqual([]);
  expect(result.marginAlerts).toEqual([]);
});
it('variance reads no replenishment or purchase-order tables', async () => {
  const select = vi.fn<(table: string) => Promise<never[]>>(async () => []);
  const result = await loadInventoryIntelligence(
    { select } as unknown as AdminSupabaseClient,
    'shop',
    [item],
    Date.now(),
    'variance',
  );
  expect(select.mock.calls.map(([table]) => table).sort()).toEqual([
    'inventory_margin_settings',
    'inventory_movements',
    'products',
    'recipe_lines',
  ]);
  expect(result.reorderSuggestions).toEqual([]);
});
