import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AdminDockContext } from './AdminDockContext';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { SidebarToggleIcon } from '../ui/SidebarToggleIcon';
import { Link, useLocation } from 'wouter';
import { clampPanelWidth, DETAIL_DEFAULT_WIDTH, panelBounds, panelDragWidth } from './panelSizing';
import './ResponsiveMasterDetail.css';

type ResponsiveMasterDetailProps = {
  list: ReactNode;
  className?: string;
  detail?: ReactNode;
  listLabel: string;
  detailLabel: string;
  detailActive: boolean;
  backHref: string;
  emptyDetail?: ReactNode;
  anchoredPanel?: boolean;
  onClosePanel?(): void;
  tabs?: readonly { id: string; label: string }[];
  activeTabId?: string | null;
  onSelectTab?(id: string): void;
  onCloseTab?(id: string): void;
};

export function ResponsiveMasterDetail({
  list,
  className,
  detail,
  listLabel,
  detailLabel,
  detailActive,
  backHref,
  emptyDetail,
  anchoredPanel = true,
  onClosePanel,
  tabs = [],
  activeTabId,
  onSelectTab,
  onCloseTab,
}: ResponsiveMasterDetailProps) {
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [, navigate] = useLocation();
  const previousActiveTab = useRef(activeTabId);
  const previousDetailActive = useRef(detailActive);
  const savedListScroll = useRef(0);
  const restoreCompactScroll = useRef(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const inlineHost = useRef<HTMLDivElement>(null);
  const dockHost = useContext(AdminDockContext);
  // One stable portal mount: physically move it between the desktop shell and
  // compact route, so editors, input focus and draft state are not remounted.
  const [panelMount] = useState(() =>
    typeof document === 'undefined' ? null : document.createElement('div'),
  );
  const panelRef = useRef<HTMLElement>(null);
  // CSS can hide the desktop dock before ResizeObserver moves the portal.
  // Retain the last panel-owned focus through that transient browser blur,
  // but never restore it after the person focuses/clicks an external control.
  const lastPanelFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!panelMount) return;
    function rememberFocus(event: FocusEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (panelMount!.contains(target)) lastPanelFocus.current = target;
      else if (target !== document.body && target !== document.documentElement)
        lastPanelFocus.current = null;
    }
    function clearOutsidePointer(event: PointerEvent) {
      if (event.target instanceof Node && !panelMount!.contains(event.target))
        lastPanelFocus.current = null;
    }
    document.addEventListener('focusin', rememberFocus);
    document.addEventListener('pointerdown', clearOutsidePointer, true);
    return () => {
      document.removeEventListener('focusin', rememberFocus);
      document.removeEventListener('pointerdown', clearOutsidePointer, true);
    };
  }, [panelMount]);
  const panelId = useId();
  const storageKey = `tux.admin.detail-width.${listLabel.toLowerCase()}`;
  const [preferredWidth, setPreferredWidth] = useState(() => {
    try {
      const value = typeof window !== 'undefined' ? window.localStorage.getItem(storageKey) : null;
      const parsed = value === null ? DETAIL_DEFAULT_WIDTH : Number(value);
      return Number.isFinite(parsed) ? parsed : DETAIL_DEFAULT_WIDTH;
    } catch {
      return DETAIL_DEFAULT_WIDTH;
    }
  });
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [wideViewport, setWideViewport] = useState(false);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    rtl: boolean;
  } | null>(null);
  const widthRef = useRef(preferredWidth);
  const [dragging, setDragging] = useState(false);
  const bounds = panelBounds(workspaceWidth);
  const split = anchoredPanel && detailActive && wideViewport && bounds !== null && !!dockHost;
  const rail = split && collapsed;
  const panelMode = rail ? 'rail' : split ? 'split' : 'compact';
  // The list remains mounted (retaining its filters and search), but compact
  // layouts replace it visually with the record. Save its actual document
  // position before a record click, and return there rather than the top.
  useEffect(() => {
    if (detailActive) return;
    function remember() {
      savedListScroll.current = window.scrollY;
    }
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, [detailActive]);
  useLayoutEffect(() => {
    if (previousDetailActive.current === detailActive) return;
    previousDetailActive.current = detailActive;
    if (detailActive && panelMode === 'compact') {
      restoreCompactScroll.current = true;
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (!detailActive && restoreCompactScroll.current) {
      restoreCompactScroll.current = false;
      const target = savedListScroll.current;
      window.scrollTo({ top: target, behavior: 'instant' });
    }
  }, [detailActive, panelMode]);

  const panelWidth = bounds
    ? expanded
      ? bounds.max
      : clampPanelWidth(preferredWidth, workspaceWidth)
    : DETAIL_DEFAULT_WIDTH;
  function setWidth(value: number, persist: boolean) {
    const next = clampPanelWidth(value, workspaceWidth);
    widthRef.current = next;
    setPreferredWidth(next);
    setExpanded(false);
    if (persist) {
      try {
        window.localStorage.setItem(storageKey, String(next));
      } catch {
        /* Optional local preference. */
      }
    }
  }
  useLayoutEffect(() => {
    if (!panelMount || !inlineHost.current) return;
    const target = split && dockHost ? dockHost : inlineHost.current;
    if (panelMount.parentElement !== target) {
      // Moving the same DOM node preserves React and native input state. Restore
      // keyboard focus only if the moved subtree previously owned it.
      const focused = document.activeElement;
      const ownedFocus = focused instanceof HTMLElement && panelMount.contains(focused);
      const transientBlur = focused === document.body || focused === document.documentElement;
      const candidate = ownedFocus ? focused : transientBlur ? lastPanelFocus.current : null;
      target.appendChild(panelMount);
      if (candidate instanceof HTMLElement && panelMount.contains(candidate))
        candidate.focus({ preventScroll: true });
    }
  }, [panelMount, dockHost, split]);
  useLayoutEffect(() => {
    return () => panelMount?.remove();
  }, [panelMount]);
  useEffect(() => {
    if (!anchoredPanel || !workspaceRef.current) return;
    const element = workspaceRef.current;
    const media = window.matchMedia('(min-width: 1101px)');
    function measure() {
      // The panel is an independent grid track, so list width alone shrinks
      // while dragging. Measure the combined usable width, not just the list.
      const dockWidth =
        dockHost && panelMount?.parentElement === dockHost ? dockHost.clientWidth : 0;
      setWorkspaceWidth(Math.round(element.clientWidth + dockWidth));
      setWideViewport(media.matches);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (dockHost) observer.observe(dockHost);
    media.addEventListener('change', measure);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', measure);
      window.removeEventListener('resize', measure);
    };
  }, [anchoredPanel, dockHost, panelMount]);
  useEffect(() => {
    if (!anchoredPanel) return;
    if (detailActive) panelRef.current?.focus({ preventScroll: true });
    else {
      setExpanded(false);
      setCollapsed(false);
    }
  }, [anchoredPanel, detailActive]);
  useEffect(() => {
    if (previousActiveTab.current !== activeTabId) {
      previousActiveTab.current = activeTabId;
      // Selecting another record from the list opens its detail deliberately.
      if (activeTabId) setCollapsed(false);
    }
  }, [activeTabId]);
  function closePanel() {
    // Let the owning route decide whether its dirty-form/progress guards permit closing.
    if (onClosePanel) onClosePanel();
    else navigate(backHref);
  }
  const tabsLabel =
    listLabel === 'Orders' ? 'Open order tabs' : `Open ${listLabel.toLowerCase()} tabs`;
  const panelLabel = detailLabel.toLocaleLowerCase();
  const recordPanel = (
    <div
      className="admin-record-panel"
      data-panel-owner={className}
      data-panel-mode={anchoredPanel ? panelMode : undefined}
      data-detail-active={detailActive ? 'true' : 'false'}
      data-panel-dragging={dragging ? 'true' : undefined}
      style={
        split ? ({ '--admin-detail-width': String(panelWidth) + 'px' } as CSSProperties) : undefined
      }
    >
      {split && !rail && bounds ? (
        <div
          className="admin-detail-panel__splitter"
          role="separator"
          aria-label={`Resize ${detailLabel.toLowerCase()}`}
          aria-orientation="vertical"
          aria-controls={panelId}
          aria-valuemin={bounds.min}
          aria-valuemax={bounds.max}
          aria-valuenow={panelWidth}
          aria-valuetext={`${panelWidth} pixels`}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            drag.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startWidth: panelWidth,
              rtl: getComputedStyle(event.currentTarget).direction === 'rtl',
            };
            widthRef.current = panelWidth;
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(true);
          }}
          onPointerMove={(event) => {
            const active = drag.current;
            if (!active || active.pointerId !== event.pointerId) return;
            setWidth(
              panelDragWidth(
                active.startWidth,
                active.startX,
                event.clientX,
                workspaceWidth,
                active.rtl,
              ),
              false,
            );
          }}
          onPointerUp={(event) => {
            if (drag.current?.pointerId !== event.pointerId) return;
            drag.current = null;
            setWidth(widthRef.current, true);
            setDragging(false);
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragging(false);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setDragging(false);
          }}
          onKeyDown={(event) => {
            const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
            const step = event.shiftKey ? 64 : 24;
            const requested =
              event.key === 'Home'
                ? bounds.min
                : event.key === 'End'
                  ? bounds.max
                  : event.key === 'ArrowLeft'
                    ? panelWidth + (rtl ? -step : step)
                    : event.key === 'ArrowRight'
                      ? panelWidth + (rtl ? step : -step)
                      : null;
            if (requested === null) return;
            event.preventDefault();
            setWidth(requested, true);
          }}
        />
      ) : null}
      <aside
        id={panelId}
        ref={panelRef}
        className="admin-master-detail__detail"
        aria-label={detailLabel}
        tabIndex={anchoredPanel && detailActive ? -1 : undefined}
        onKeyDown={
          anchoredPanel
            ? (event) => {
                if (
                  event.key === 'Escape' &&
                  !event.defaultPrevented &&
                  !(event.target as HTMLElement).closest('dialog,[role="dialog"]')
                ) {
                  event.preventDefault();
                  closePanel();
                }
              }
            : undefined
        }
      >
        {detailActive ? (
          <>
            <Link
              className="admin-master-detail__back"
              href={backHref}
              onClick={
                anchoredPanel && onClosePanel
                  ? (event) => {
                      event.preventDefault();
                      closePanel();
                    }
                  : undefined
              }
            >
              ← Back to {listLabel.toLocaleLowerCase()}
            </Link>
            {anchoredPanel ? (
              <div
                className="admin-detail-panel__toolbar"
                data-multiple-tabs={tabs.length > 1 ? 'true' : undefined}
              >
                {tabs.length > 0 ? (
                  <div
                    className="admin-detail-panel__tabs"
                    role="tablist"
                    aria-label={tabsLabel}
                    aria-orientation={rail ? 'vertical' : 'horizontal'}
                  >
                    {tabs.map((tab, index) => (
                      <div
                        className="admin-detail-panel__tab"
                        data-selected={tab.id === activeTabId}
                        key={tab.id}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={tab.id === activeTabId}
                          tabIndex={tab.id === activeTabId ? 0 : -1}
                          aria-controls={`${panelId}-content`}
                          aria-label={tab.label}
                          title={tab.label}
                          onClick={() => {
                            if (rail) setCollapsed(false);
                            onSelectTab?.(tab.id);
                          }}
                          onKeyDown={(event) => {
                            const next =
                              event.key === (rail ? 'ArrowDown' : 'ArrowRight')
                                ? (index + 1) % tabs.length
                                : event.key === (rail ? 'ArrowUp' : 'ArrowLeft')
                                  ? (index + tabs.length - 1) % tabs.length
                                  : event.key === 'Home'
                                    ? 0
                                    : event.key === 'End'
                                      ? tabs.length - 1
                                      : -1;
                            if (next < 0) return;
                            event.preventDefault();
                            onSelectTab?.(tabs[next]!.id);
                            const buttons = event.currentTarget
                              .closest('[role="tablist"]')
                              ?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                            buttons?.item(next)?.focus();
                          }}
                        >
                          <span className="admin-detail-panel__tab-label">{tab.label}</span>
                          <span className="admin-detail-panel__tab-rail-label" aria-hidden="true">
                            {/\d+$/.test(tab.label)
                              ? tab.label.match(/\d+$/)?.[0]?.slice(-3)
                              : tab.label.trim().slice(0, 2).toLocaleUpperCase()}
                          </span>
                        </button>
                        <button
                          className="admin-detail-panel__tab-close"
                          type="button"
                          aria-label={`Close ${tab.label} tab`}
                          onClick={(event) => {
                            const tabList = event.currentTarget.closest('[role="tablist"]');
                            const buttons =
                              tabList?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                            if (buttons && buttons.length > 1) {
                              const focusIndex =
                                activeTabId === tab.id
                                  ? index === tabs.length - 1
                                    ? index - 1
                                    : index + 1
                                  : tabs.findIndex((entry) => entry.id === activeTabId);
                              buttons.item(focusIndex)?.focus();
                            }
                            onCloseTab?.(tab.id);
                          }}
                        >
                          <X size={15} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <strong>{detailLabel}</strong>
                )}
                <div className="admin-detail-panel__controls">
                  {tabs.length > 1 ? (
                    <span className="admin-detail-panel__tab-count">
                      {tabs.length} {rail ? 'tabs' : 'open tabs'}
                    </span>
                  ) : null}
                  <button
                    className="admin-icon-button admin-detail-panel__expand"
                    type="button"
                    aria-label={`${expanded ? 'Restore' : 'Expand'} ${panelLabel}`}
                    title={`${expanded ? 'Restore' : 'Expand'} ${panelLabel}`}
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? (
                      <Minimize2 size={18} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={18} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    className="admin-icon-button admin-detail-panel__collapse"
                    type="button"
                    aria-label={`${rail ? 'Reopen' : 'Collapse'} ${panelLabel}`}
                    title={`${rail ? 'Reopen' : 'Collapse'} ${panelLabel}`}
                    aria-expanded={!rail}
                    aria-controls={`${panelId}-content`}
                    onClick={() => setCollapsed(!collapsed)}
                  >
                    <SidebarToggleIcon right />
                  </button>
                  <button
                    className="admin-icon-button admin-detail-panel__close"
                    type="button"
                    aria-label={`Close ${panelLabel}`}
                    title={`Close ${panelLabel}`}
                    onClick={closePanel}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}
            <div
              id={`${panelId}-content`}
              className="admin-detail-panel__content"
              role={anchoredPanel && tabs.length > 0 ? 'tabpanel' : undefined}
              aria-label={
                anchoredPanel && tabs.length > 0
                  ? (tabs.find((tab) => tab.id === activeTabId)?.label ?? detailLabel)
                  : undefined
              }
              hidden={rail}
            >
              {detail}
            </div>
          </>
        ) : (
          emptyDetail
        )}
      </aside>
    </div>
  );
  return (
    <div
      ref={workspaceRef}
      data-panel-mode={anchoredPanel ? panelMode : undefined}
      data-panel-dragging={dragging ? 'true' : undefined}
      className={className ? `admin-master-detail ${className}` : 'admin-master-detail'}
      data-detail-active={detailActive ? 'true' : 'false'}
      data-admin-master-detail
      data-anchored-panel={anchoredPanel ? 'true' : undefined}
      data-panel-expanded={anchoredPanel && detailActive && expanded ? 'true' : undefined}
    >
      <section
        className="admin-master-detail__list"
        aria-label={listLabel}
        onClickCapture={() => {
          if (!detailActive) savedListScroll.current = window.scrollY;
        }}
      >
        {list}
      </section>
      <div ref={inlineHost} className="admin-record-panel__inline" />
      {panelMount ? createPortal(recordPanel, panelMount) : recordPanel}
    </div>
  );
}
