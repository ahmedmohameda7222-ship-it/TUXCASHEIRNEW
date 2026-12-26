import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { SidebarToggleIcon } from '../ui/SidebarToggleIcon';
import { Link } from 'wouter';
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
  anchoredPanel = false,
  onClosePanel,
  tabs = [],
  activeTabId,
  onSelectTab,
  onCloseTab,
}: ResponsiveMasterDetailProps) {
  const [expanded, setExpanded] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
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
  const split = anchoredPanel && detailActive && wideViewport && bounds !== null;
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
  useEffect(() => {
    if (!anchoredPanel || !workspaceRef.current) return;
    const element = workspaceRef.current;
    const media = window.matchMedia('(min-width: 1101px)');
    function measure() {
      setWorkspaceWidth(element.clientWidth);
      setWideViewport(media.matches);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    media.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', measure);
    };
  }, [anchoredPanel]);
  useEffect(() => {
    if (!anchoredPanel) return;
    if (detailActive) panelRef.current?.focus({ preventScroll: true });
    else setExpanded(false);
  }, [anchoredPanel, detailActive]);
  return (
    <div
      ref={workspaceRef}
      style={split ? ({ '--admin-detail-width': `${panelWidth}px` } as CSSProperties) : undefined}
      data-panel-mode={anchoredPanel ? (split ? 'split' : 'compact') : undefined}
      data-panel-dragging={dragging ? 'true' : undefined}
      className={className ? `admin-master-detail ${className}` : 'admin-master-detail'}
      data-detail-active={detailActive ? 'true' : 'false'}
      data-admin-master-detail
      data-anchored-panel={anchoredPanel ? 'true' : undefined}
      data-panel-expanded={anchoredPanel && detailActive && expanded ? 'true' : undefined}
    >
      <section className="admin-master-detail__list" aria-label={listLabel}>
        {list}
      </section>
      {split && bounds ? (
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
                  setExpanded(false);
                  onClosePanel?.();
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
                anchoredPanel
                  ? (event) => {
                      event.preventDefault();
                      setExpanded(false);
                      onClosePanel?.();
                    }
                  : undefined
              }
            >
              ← Back to {listLabel.toLocaleLowerCase()}
            </Link>
            {anchoredPanel ? (
              <div className="admin-detail-panel__toolbar">
                {tabs.length > 0 ? (
                  <div
                    className="admin-detail-panel__tabs"
                    role="tablist"
                    aria-label={
                      listLabel === 'Orders'
                        ? 'Open order tabs'
                        : `Open ${listLabel.toLowerCase()} tabs`
                    }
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
                          onClick={() => onSelectTab?.(tab.id)}
                          onKeyDown={(event) => {
                            const next =
                              event.key === 'ArrowRight'
                                ? (index + 1) % tabs.length
                                : event.key === 'ArrowLeft'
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
                          {tab.label}
                        </button>
                        <button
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
                  <button
                    className="admin-icon-button"
                    type="button"
                    aria-label={`${expanded ? 'Restore' : 'Expand'} ${detailLabel.toLocaleLowerCase()}`}
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? (
                      <Minimize2 size={18} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={18} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    className="admin-icon-button"
                    type="button"
                    aria-label={`Close ${detailLabel.toLocaleLowerCase()}`}
                    onClick={() => {
                      setExpanded(false);
                      onClosePanel?.();
                    }}
                  >
                    <SidebarToggleIcon right />
                  </button>
                </div>
              </div>
            ) : null}
            {anchoredPanel && tabs.length > 0 ? (
              <div
                id={`${panelId}-content`}
                role="tabpanel"
                aria-label={tabs.find((tab) => tab.id === activeTabId)?.label ?? detailLabel}
              >
                {detail}
              </div>
            ) : (
              detail
            )}
          </>
        ) : (
          emptyDetail
        )}
      </aside>
    </div>
  );
}
