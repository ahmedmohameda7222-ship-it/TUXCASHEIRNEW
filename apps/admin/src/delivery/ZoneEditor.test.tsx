import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ZoneEditor } from './ZoneEditor';

const callbacks = { onSave: vi.fn(), onCancel: vi.fn(), onDelete: vi.fn(), onDirty: vi.fn() };
const render = (zone: Parameters<typeof ZoneEditor>[0]['zone']) =>
  renderToStaticMarkup(<ZoneEditor zone={zone} pending={false} error={null} {...callbacks} />);

describe('delivery fee input', () => {
  it('starts empty with a placeholder rather than a zero value', () => {
    expect(render(null)).toMatch(
      /<input[^>]*inputMode="decimal"[^>]*placeholder="0.00"[^>]*value=""/i,
    );
  });
  it('preserves an existing explicitly saved zero fee', () => {
    expect(
      render({
        id: 'existing',
        shopId: 'shop',
        name: 'Zone',
        version: 1,
        active: true,
        feeMinor: 0,
        sortOrder: 0,
      }),
    ).toMatch(/<input[^>]*inputMode="decimal"[^>]*value="0.00"/i);
  });
});
