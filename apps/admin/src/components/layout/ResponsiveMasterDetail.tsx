import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Minimize2, X } from 'lucide-react';
import { SidebarToggleIcon } from '../ui/SidebarToggleIcon';
import { Link } from 'wouter';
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
}: ResponsiveMasterDetailProps) {
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!anchoredPanel) return;
    if (detailActive) panelRef.current?.focus({ preventScroll: true });
    else setExpanded(false);
  }, [anchoredPanel, detailActive]);
  return (
    <div
      className={className ? `admin-master-detail ${className}` : 'admin-master-detail'}
      data-detail-active={detailActive ? 'true' : 'false'}
      data-admin-master-detail
      data-anchored-panel={anchoredPanel ? 'true' : undefined}
      data-panel-expanded={anchoredPanel && detailActive && expanded ? 'true' : undefined}
    >
      <section className="admin-master-detail__list" aria-label={listLabel}>
        {list}
      </section>
      <aside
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
                <strong>{detailLabel}</strong>
                <button
                  className="admin-icon-button"
                  type="button"
                  aria-label={`${expanded ? 'Restore' : 'Expand'} ${detailLabel.toLocaleLowerCase()}`}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? (
                    <Minimize2 size={18} aria-hidden="true" />
                  ) : (
                    <SidebarToggleIcon right />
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
                  <X size={20} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            {detail}
          </>
        ) : (
          emptyDetail
        )}
      </aside>
    </div>
  );
}
