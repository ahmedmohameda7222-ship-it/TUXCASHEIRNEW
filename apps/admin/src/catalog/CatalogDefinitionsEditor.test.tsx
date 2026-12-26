import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CatalogDefinitionsEditor } from './CatalogDefinitionsEditor';
const category = {
  id: 'cat',
  shopId: 'shop',
  slug: 'burgers',
  name: 'Burgers',
  description: null,
  sortOrder: 10,
  active: true,
};
const modifier = {
  id: 'mod',
  shopId: 'shop',
  name: 'Cheese',
  priceMinor: 200,
  sortOrder: 10,
  active: true,
};
describe('simple definition editor', () => {
  it('publishes the selected category without raw numeric order or another review page', () => {
    const html = renderToStaticMarkup(
      <CatalogDefinitionsEditor
        collection="categories"
        definition={category}
        isNew={false}
        canEdit
        busy={false}
        onPublish={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(html).toContain('Category name');
    expect(html).toContain('Burgers');
    expect(html).toContain('Publish');
    expect(html).toContain('Delete category');
    expect(html).not.toContain('Archived');
    expect(html).not.toContain('Sort order');
    expect(html).not.toContain('Draft');
  });
  it('extra editor offers price and one availability field', () => {
    const html = renderToStaticMarkup(
      <CatalogDefinitionsEditor
        collection="modifiers"
        definition={modifier}
        isNew={false}
        canEdit
        busy={false}
        onPublish={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(html).toContain('Extra name');
    expect(html).toContain('Price (EGP)');
    expect(html).toContain('2.00');
    expect(html).toContain('Delete extra');
    expect(html).not.toContain('Archived');
  });
  it('disables publication for a read-only viewer', () => {
    const html = renderToStaticMarkup(
      <CatalogDefinitionsEditor
        collection="categories"
        definition={category}
        isNew={false}
        canEdit={false}
        busy={false}
        onPublish={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(html).toMatch(/type="submit"[^>]*disabled/);
  });
});
