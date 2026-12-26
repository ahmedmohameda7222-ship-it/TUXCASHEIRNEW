export const DETAIL_MIN_WIDTH = 340;
export const DETAIL_DEFAULT_WIDTH = 440;
export const DETAIL_MAX_WIDTH = 760;
export const DETAIL_LIST_MIN_WIDTH = 330;
export const DETAIL_SPLITTER_WIDTH = 16;

export function panelBounds(workspaceWidth: number): { min: number; max: number } | null {
  const max = Math.min(
    DETAIL_MAX_WIDTH,
    Math.floor(workspaceWidth - DETAIL_LIST_MIN_WIDTH - DETAIL_SPLITTER_WIDTH),
  );
  return max < DETAIL_MIN_WIDTH ? null : { min: DETAIL_MIN_WIDTH, max };
}

export function clampPanelWidth(requested: number, workspaceWidth: number): number {
  const bounds = panelBounds(workspaceWidth);
  if (!bounds) return DETAIL_DEFAULT_WIDTH;
  return Math.min(
    bounds.max,
    Math.max(bounds.min, Number.isFinite(requested) ? Math.round(requested) : DETAIL_DEFAULT_WIDTH),
  );
}

export function panelDragWidth(
  startWidth: number,
  startX: number,
  currentX: number,
  workspaceWidth: number,
  rtl: boolean,
): number {
  return clampPanelWidth(
    startWidth + (rtl ? currentX - startX : startX - currentX),
    workspaceWidth,
  );
}
