import { describe, expect, it } from 'vitest';
import {
  parseIngredientRemovals,
  resolveIngredientRemovals,
  assertIngredientRemovalRecipeMapping,
  withoutBaseRecipeIngredient,
} from './ingredientRemovals';
const id = '11111111-1111-4111-8111-111111111111',
  item = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const onion = { id, label: 'Onion', inventoryItemId: item };
describe('ingredient removals', () => {
  it('retains exact trusted snapshot, omits only its mapped base recipe and permits legacy empty', () => {
    expect(parseIngredientRemovals(undefined)).toEqual([]);
    const defs = parseIngredientRemovals([onion]);
    expect(resolveIngredientRemovals(defs, [id])).toEqual(defs);
    expect(withoutBaseRecipeIngredient(defs, item)).toBe(true);
    expect(withoutBaseRecipeIngredient(defs, other)).toBe(false);
    expect(() => assertIngredientRemovalRecipeMapping(defs, [item])).not.toThrow();
  });
  it('rejects duplicate ids, labels, mapped inventory rows, tampered or foreign IDs', () => {
    expect(() => parseIngredientRemovals([onion, onion])).toThrow();
    expect(() => parseIngredientRemovals([onion, { ...onion, id: other }])).toThrow();
    expect(() => parseIngredientRemovals([{ ...onion, priceMinor: -1 }])).toThrow();
    expect(() => resolveIngredientRemovals([onion], [other])).toThrow();
    expect(() => resolveIngredientRemovals([onion], [id, id])).toThrow();
    expect(() => assertIngredientRemovalRecipeMapping([onion], [other])).toThrow();
  });
  it('requires an exact base row whenever recipe exists and kitchen-only never removes stock', () => {
    const kitchen = { ...onion, inventoryItemId: null };
    expect(() => assertIngredientRemovalRecipeMapping([kitchen], [])).not.toThrow();
    expect(() => assertIngredientRemovalRecipeMapping([kitchen], [item])).toThrow();
    expect(() => assertIngredientRemovalRecipeMapping([onion], [])).toThrow();
    expect(withoutBaseRecipeIngredient([kitchen], item)).toBe(false);
  });
});
