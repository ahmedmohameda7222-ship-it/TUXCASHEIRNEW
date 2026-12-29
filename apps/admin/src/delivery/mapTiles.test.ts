import { describe, expect, it } from 'vitest';
import { tileRectangle, tilesForViewport } from './mapTiles';

describe('delivery map tile coverage', () => {
  it('covers a 640px viewport with bounded tile IDs and reuses overlaps on pan', () => {
    const initial = tilesForViewport(1200, 1300, 13, 640, 640, 128);
    const next = tilesForViewport(1250, 1320, 13, 640, 640, 128);
    expect(initial.length).toBeLessThanOrEqual(25);
    expect(next.filter((tile) => initial.some((old) => old.id === tile.id)).length).toBeGreaterThan(
      8,
    );
    const visible = tilesForViewport(1200, 1300, 13, 640, 640);
    const rectangles = visible.map((tile) => tileRectangle(tile, 13, 1200, 1300, 640, 640));
    for (const x of [0, 25, 50, 75, 99.99])
      for (const y of [0, 25, 50, 75, 99.99]) {
        expect(
          rectangles.some(
            (r) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height,
          ),
        ).toBe(true);
      }
  });
  it('scales old tile to the exact same world location when zoom changes', () => {
    const tile = { id: '13/3/4', x: 3, y: 4, zoom: 13 };
    const old = tileRectangle(tile, 13, 3 * 256, 4 * 256, 640, 640);
    const next = tileRectangle(tile, 14, 3 * 512, 4 * 512, 640, 640);
    expect(next.left).toBe(old.left);
    expect(next.top).toBe(old.top);
    expect(next.width).toBe(old.width * 2);
    expect(next.height).toBe(old.height * 2);
  });
});
