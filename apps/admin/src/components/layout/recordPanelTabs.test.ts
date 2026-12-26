import { describe, expect, it } from 'vitest';
import { closeRecordTab, reconcileRecordTabs, type RecordPanelTabs } from './recordPanelTabs';

describe('record inspector tabs', () => {
  it('retains and relabels visited records without duplicate IDs', () => {
    let state: RecordPanelTabs = { scope: 'shop-a', tabs: [] };
    state = reconcileRecordTabs(state, 'shop-a', 'a', 'First');
    const two = reconcileRecordTabs(state, 'shop-a', 'b', 'Second');
    expect(two.tabs).toEqual([
      { id: 'a', label: 'First' },
      { id: 'b', label: 'Second' },
    ]);
    expect(reconcileRecordTabs(two, 'shop-a', 'a', 'Renamed').tabs).toEqual([
      { id: 'a', label: 'Renamed' },
      { id: 'b', label: 'Second' },
    ]);
    expect(reconcileRecordTabs(two, 'shop-a', 'a', null)).toBe(two);
  });

  it('never restores names from a previous scope or invents a tab before authorized data loads', () => {
    const previous = { scope: 'shop-a', tabs: [{ id: 'a', label: 'Private name' }] };
    expect(reconcileRecordTabs(previous, 'shop-b', 'a', null)).toEqual({
      scope: 'shop-b',
      tabs: [],
    });
    expect(reconcileRecordTabs(previous, 'shop-b', 'b', 'New customer')).toEqual({
      scope: 'shop-b',
      tabs: [{ id: 'b', label: 'New customer' }],
    });
  });

  it('closes only the selected tab and chooses its surviving neighbor', () => {
    const tabs = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ];
    expect(closeRecordTab(tabs, 'b', 'b')).toEqual({ tabs: [tabs[0], tabs[2]], selectedId: 'c' });
    expect(closeRecordTab(tabs, 'b', 'a')).toEqual({ tabs: [tabs[0], tabs[2]], selectedId: 'a' });
    expect(closeRecordTab([tabs[0]!], 'a', 'a')).toEqual({ tabs: [], selectedId: null });
  });
});
