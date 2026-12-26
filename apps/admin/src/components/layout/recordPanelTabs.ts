import { useEffect, useState } from 'react';

export type RecordPanelTab = { id: string; label: string };
export type RecordPanelTabs = {
  scope: string | undefined;
  tabs: readonly RecordPanelTab[];
};

/** Retain only authorized, explicitly visited records in the current scope. */
export function reconcileRecordTabs(
  state: RecordPanelTabs,
  scope: string | undefined,
  selectedId: string | null,
  selectedLabel: string | null,
): RecordPanelTabs {
  const current = state.scope === scope ? state : { scope, tabs: [] };
  if (!scope || !selectedId || !selectedLabel?.trim()) return current;
  const existing = current.tabs.find((tab) => tab.id === selectedId);
  if (existing?.label === selectedLabel) return current;
  return {
    scope,
    tabs: existing
      ? current.tabs.map((tab) =>
          tab.id === selectedId ? { id: selectedId, label: selectedLabel } : tab,
        )
      : [...current.tabs, { id: selectedId, label: selectedLabel }],
  };
}

export function closeRecordTab(
  tabs: readonly RecordPanelTab[],
  id: string,
  selectedId: string | null,
) {
  const index = tabs.findIndex((tab) => tab.id === id);
  const remaining = tabs.filter((tab) => tab.id !== id);
  return {
    tabs: remaining,
    selectedId:
      selectedId === id
        ? (remaining[Math.min(Math.max(0, index), remaining.length - 1)]?.id ?? null)
        : selectedId,
  };
}

/** Route-owned records use one consistent open/close-tab policy without a second route store. */
export function useRecordPanelTabs(
  scope: string | undefined,
  selectedId: string | null,
  selectedLabel: string | null,
  navigateTo: (id: string | null) => void,
) {
  const [state, setState] = useState<RecordPanelTabs>({ scope, tabs: [] });
  const current = reconcileRecordTabs(state, scope, selectedId, selectedLabel);
  useEffect(() => {
    setState((previous) => reconcileRecordTabs(previous, scope, selectedId, selectedLabel));
  }, [scope, selectedId, selectedLabel]);
  return {
    tabs: current.tabs,
    activeTabId: selectedId,
    onSelectTab(id: string) {
      if (current.tabs.some((tab) => tab.id === id)) navigateTo(id);
    },
    onCloseTab(id: string) {
      const next = closeRecordTab(current.tabs, id, selectedId);
      setState({ scope, tabs: next.tabs });
      if (next.selectedId !== selectedId) navigateTo(next.selectedId);
    },
    onClosePanel() {
      setState({ scope, tabs: [] });
      navigateTo(null);
    },
  };
}
