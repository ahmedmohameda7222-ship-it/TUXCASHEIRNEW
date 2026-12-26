import { describe, expect, it } from 'vitest';
import { catalogCommandSchema } from '../../api/admin/catalog';

const id = '11111111-1111-4111-8111-111111111111';
const root = { type: 'publish.direct', shopId: id, expectedVersion: 1, commandId: id };
describe('catalog deletion contract', () => {
  it('accepts only a single scoped identity and supported delete entity', () => {
    for (const entity of ['product', 'category', 'modifier']) {
      const patch = { kind: 'delete', entity, id };
      expect(catalogCommandSchema.safeParse({ ...root, patch }).success).toBe(true);
      expect(
        catalogCommandSchema.safeParse({ ...root, patch: { ...patch, shopId: id } }).success,
      ).toBe(false);
      expect(
        catalogCommandSchema.safeParse({ ...root, patch: { ...patch, id: 'invalid' } }).success,
      ).toBe(false);
    }
    expect(
      catalogCommandSchema.safeParse({
        ...root,
        patch: { kind: 'delete', entity: 'inventory', id },
      }).success,
    ).toBe(false);
  });
});
