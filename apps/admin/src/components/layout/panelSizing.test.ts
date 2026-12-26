import { describe, expect, it } from 'vitest';
import { panelBounds, clampPanelWidth, panelDragWidth } from './panelSizing';
describe('shared inspector sizing', () => {
  it('reserves the minimum list and separator inside the measured workspace', () => {
    expect(panelBounds(677)).toBeNull();
    expect(panelBounds(678)).toEqual({ min: 340, max: 340 });
    expect(panelBounds(1000)).toEqual({ min: 340, max: 662 });
    expect(panelBounds(2000)).toEqual({ min: 340, max: 760 });
  });
  it('clamps a restored width to the current container', () => {
    expect(clampPanelWidth(900, 1000)).toBe(662);
    expect(clampPanelWidth(100, 1000)).toBe(340);
    expect(clampPanelWidth(Number.NaN, 1000)).toBe(440);
    expect(clampPanelWidth(500, 500)).toBe(440);
  });
  it('grows a right pane when dragging left, and mirrors a left pane', () => {
    expect(panelDragWidth(440, 700, 600, 1000, false)).toBe(540);
    expect(panelDragWidth(440, 700, 800, 1000, false)).toBe(340);
    expect(panelDragWidth(440, 700, 800, 1000, true)).toBe(540);
  });
});
