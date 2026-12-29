export type MapTile = { id: string; zoom: number; x: number; y: number };
export const tileSize = 256;
export function tilesForViewport(
  x: number,
  y: number,
  zoom: number,
  width: number,
  height: number,
  padding = 0,
): MapTile[] {
  const max = 2 ** zoom - 1;
  const result: MapTile[] = [];
  for (
    let ty = Math.max(0, Math.floor((y - height / 2 - padding) / tileSize));
    ty <= Math.min(max, Math.ceil((y + height / 2 + padding) / tileSize) - 1);
    ty++
  ) {
    for (
      let tx = Math.max(0, Math.floor((x - width / 2 - padding) / tileSize));
      tx <= Math.min(max, Math.ceil((x + width / 2 + padding) / tileSize) - 1);
      tx++
    ) {
      result.push({ id: `${zoom}/${tx}/${ty}`, zoom, x: tx, y: ty });
    }
  }
  return result;
}
export function tileRectangle(
  tile: MapTile,
  zoom: number,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const size = tileSize * 2 ** (zoom - tile.zoom);
  return {
    left: ((tile.x * size - x + width / 2) / width) * 100,
    top: ((tile.y * size - y + height / 2) / height) * 100,
    width: (size / width) * 100,
    height: (size / height) * 100,
  };
}
