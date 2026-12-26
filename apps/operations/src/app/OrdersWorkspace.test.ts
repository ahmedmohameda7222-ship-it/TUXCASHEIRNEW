import {
  instant,
  parseEntityId,
  type MenuCategory,
  type MenuCategoryId,
  type Product,
  type ProductId,
  type ShopId,
  type WorkerId,
  type WorkerMenuLayout,
} from '@tux/domain';
import { describe, expect, it } from 'vitest';
import {
  productFamiliesForCategory,
  reconcileCategoryOrder,
  resolveWorkerMenuPreferencePresentation,
} from './OrdersWorkspace';
import { filterProductsForMenu } from './menuProductOrder';
import type { WorkerMenuPreferenceLoadState } from './menuLayoutEditorSession';

const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const workerId = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222222');

function category(index: number, name: string): MenuCategory {
  return {
    id: parseEntityId<MenuCategoryId>(`33333333-3333-4333-8333-${String(index).padStart(12, '0')}`),
    shopId,
    name,
    sortOrder: index - 1,
    active: true,
  };
}

function product(
  index: number,
  options: {
    readonly name: string;
    readonly categoryId: MenuCategoryId;
    readonly family?: string | null;
    readonly sortOrder: number;
    readonly active?: boolean;
  },
): Product {
  return {
    id: parseEntityId<ProductId>(`44444444-4444-4444-8444-${String(index).padStart(12, '0')}`),
    shopId,
    categoryId: options.categoryId,
    name: options.name,
    description: null,
    priceMinor: 0 as Product['priceMinor'],
    imageKey: null,
    family: options.family ?? null,
    active: options.active ?? true,
    soldOut: false,
    isCombo: false,
    sortOrder: options.sortOrder,
  };
}

const burgers = category(1, 'Burgers');
const sides = category(2, 'Sides');
const drinks = category(3, 'Drinks');

function preference(
  categoryOrder: readonly MenuCategoryId[],
  productOrderByCategory: WorkerMenuLayout['productOrderByCategory'] = {},
): WorkerMenuLayout {
  return {
    shopId,
    workerId,
    categoryOrder,
    categoryAlignment: 'right',
    productOrderByCategory,
    layoutVersion: 4,
    updatedAt: instant(new Date('2026-08-25T04:00:00.000Z')),
    syncState: 'CLEAN',
  };
}

describe('reconcileCategoryOrder', () => {
  it('keeps saved active categories first and appends newly active configuration categories', () => {
    const staleId = parseEntityId<MenuCategoryId>('33333333-3333-4333-8333-999999999999');

    expect(
      reconcileCategoryOrder(
        [burgers, sides, drinks],
        preference([drinks.id, staleId, burgers.id]),
      ).map((item) => item.name),
    ).toEqual(['Drinks', 'Burgers', 'Sides']);
  });

  it('uses configuration order when the worker has no saved preference', () => {
    expect(reconcileCategoryOrder([burgers, sides, drinks], null)).toEqual([
      burgers,
      sides,
      drinks,
    ]);
  });
});

describe('productFamiliesForCategory', () => {
  it('derives ordered contextual families only from active products in the selected category', () => {
    const products = [
      product(1, {
        name: 'Single Smashed Patty',
        categoryId: burgers.id,
        family: 'TUX',
        sortOrder: 0,
      }),
      product(2, {
        name: 'Double Smashed Patty',
        categoryId: burgers.id,
        family: 'TUX',
        sortOrder: 1,
      }),
      product(3, {
        name: 'Single TUXIFY',
        categoryId: burgers.id,
        family: 'TUXIFY',
        sortOrder: 2,
      }),
      product(4, { name: "Johnny's", categoryId: burgers.id, family: null, sortOrder: 3 }),
      product(5, {
        name: 'Blank family',
        categoryId: burgers.id,
        family: '   ',
        sortOrder: 4,
      }),
      product(6, {
        name: 'Inactive family',
        categoryId: burgers.id,
        family: 'HIDDEN',
        sortOrder: 5,
        active: false,
      }),
      product(7, { name: 'Soda', categoryId: drinks.id, family: 'DRINKS', sortOrder: 6 }),
    ];

    expect(productFamiliesForCategory(products, burgers.id)).toEqual(['TUX', 'TUXIFY']);
    expect(productFamiliesForCategory(products, null)).toEqual([]);
  });
});

describe('filterProductsForMenu', () => {
  const products = [
    product(1, {
      name: 'Single Smashed Patty',
      categoryId: burgers.id,
      family: 'TUX',
      sortOrder: 0,
    }),
    product(2, {
      name: 'Single TUXIFY',
      categoryId: burgers.id,
      family: 'TUXIFY',
      sortOrder: 1,
    }),
    product(3, { name: "Johnny's", categoryId: burgers.id, family: null, sortOrder: 2 }),
    product(4, { name: 'Soda', categoryId: drinks.id, family: null, sortOrder: 3 }),
  ];

  it('shows every active product in the selected category when the secondary filter is All', () => {
    expect(
      filterProductsForMenu(products, {
        selectedCategoryId: burgers.id,
        selectedFamily: null,
        search: '',
      }).map((item) => item.name),
    ).toEqual(['Single Smashed Patty', 'Single TUXIFY', "Johnny's"]);
  });

  it('uses the worker product order, drops stale IDs, and appends new products canonically', () => {
    const staleId = parseEntityId<ProductId>('44444444-4444-4444-8444-999999999999');
    const workerPreference = preference([], {
      [burgers.id]: [products[2]!.id, staleId, products[0]!.id],
    });

    expect(
      filterProductsForMenu(
        products,
        {
          selectedCategoryId: burgers.id,
          selectedFamily: null,
          search: '',
        },
        workerPreference,
      ).map((item) => item.name),
    ).toEqual(["Johnny's", 'Single Smashed Patty', 'Single TUXIFY']);
  });

  it('preserves the worker product order through global search', () => {
    const workerPreference = preference([], {
      [burgers.id]: [products[1]!.id, products[0]!.id, products[2]!.id],
    });

    expect(
      filterProductsForMenu(
        products,
        {
          selectedCategoryId: burgers.id,
          selectedFamily: null,
          search: 'single',
        },
        workerPreference,
      ).map((item) => item.name),
    ).toEqual(['Single TUXIFY', 'Single Smashed Patty']);
  });

  it('filters the selected category by family', () => {
    expect(
      filterProductsForMenu(products, {
        selectedCategoryId: burgers.id,
        selectedFamily: 'TUXIFY',
        search: '',
      }).map((item) => item.name),
    ).toEqual(['Single TUXIFY']);
  });

  it('keeps search global instead of constraining it to the selected category or family', () => {
    expect(
      filterProductsForMenu(products, {
        selectedCategoryId: burgers.id,
        selectedFamily: 'TUX',
        search: 'soda',
      }).map((item) => item.name),
    ).toEqual(['Soda']);
  });

  it('shows no products without a selected top-level category when search is empty', () => {
    expect(
      filterProductsForMenu(products, {
        selectedCategoryId: null,
        selectedFamily: null,
        search: '',
      }),
    ).toEqual([]);
  });
});

describe('worker menu preference presentation', () => {
  it('keeps the cashier fallback usable while loading and disables Menu Edit', () => {
    const state: WorkerMenuPreferenceLoadState = { status: 'LOADING' };

    expect(resolveWorkerMenuPreferencePresentation(state)).toEqual({
      preference: null,
      menuEditEnabled: false,
      errorMessage: null,
      retryVisible: false,
    });
  });

  it('shows a non-blocking load error with Retry and keeps Menu Edit disabled', () => {
    const state: WorkerMenuPreferenceLoadState = {
      status: 'ERROR',
      message: 'Menu customization could not be loaded.',
    };

    expect(resolveWorkerMenuPreferencePresentation(state)).toEqual({
      preference: null,
      menuEditEnabled: false,
      errorMessage: 'Menu customization could not be loaded.',
      retryVisible: true,
    });
  });

  it('enables Menu Edit only after READY, including intentional READY(null)', () => {
    const saved = preference([drinks.id, burgers.id]);

    expect(resolveWorkerMenuPreferencePresentation({ status: 'READY', preference: saved })).toEqual(
      {
        preference: saved,
        menuEditEnabled: true,
        errorMessage: null,
        retryVisible: false,
      },
    );
    expect(resolveWorkerMenuPreferencePresentation({ status: 'READY', preference: null })).toEqual({
      preference: null,
      menuEditEnabled: true,
      errorMessage: null,
      retryVisible: false,
    });
  });
});

describe('Task 8E Orders handoff presentation', () => {
  it('keeps customer-prefill conflict choices and parked draft actions explicit in OrdersWorkspace source', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./OrdersWorkspace.tsx', import.meta.url), 'utf8');

    expect(source).toContain('prefillIntent');
    expect(source).toContain('Keep current order');
    expect(source).toContain('Start new order for');
    expect(source).toContain('startOrderFromCustomerPrefill');
    expect(source).toContain('startFromPrefill(prefillConflict, true)');
    expect(source).toContain('Parked Orders');
    expect(source).toContain('restoreParkedDraft');
    expect(source).toContain('discardParkedDraft');
    expect(source).toContain('Restore');
    expect(source).toContain('Discard');
  });
});
