import type { ReactNode } from 'react';
import './AdminMetricStrip.css';

export type AdminSummaryMetric = {
  id: string;
  label: string;
  value: ReactNode | null;
  hint?: string;
  tone?: 'default' | 'warning' | 'critical';
  onSelect?: (() => void) | undefined;
  selected?: boolean;
  disabled?: boolean;
};

/**
 * Read-only, accessible metric tiles. Callers must supply complete, authorized
 * values from their own shop-scoped API; null explicitly means unavailable.
 * Never infer an all-shop total from a paginated list in this component.
 */
export function AdminMetricStrip({
  label,
  metrics,
  className,
  compact = false,
  featuredId,
}: {
  label: string;
  metrics: readonly AdminSummaryMetric[];
  className?: string;
  compact?: boolean;
  featuredId?: string;
}) {
  return (
    <dl
      className={[
        'admin-metric-strip',
        compact && 'admin-metric-strip--compact',
        featuredId && 'admin-metric-strip--featured',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={label}
    >
      {(featuredId
        ? [
            ...metrics.filter((metric) => metric.id === featuredId),
            ...metrics.filter((metric) => metric.id !== featuredId),
          ]
        : metrics
      ).map((metric) => (
        <div
          className={
            metric.tone && metric.tone !== 'default'
              ? `admin-metric-strip__tile admin-metric-strip--${metric.tone}`
              : 'admin-metric-strip__tile'
          }
          key={metric.id}
          data-interactive={metric.onSelect ? 'true' : undefined}
          data-selected={metric.selected ? 'true' : undefined}
          data-featured={metric.id === featuredId ? 'true' : undefined}
        >
          <dt>
            {metric.onSelect ? (
              <button
                className="admin-metric-strip__action"
                type="button"
                onClick={metric.onSelect}
                aria-pressed={metric.selected ?? false}
                disabled={metric.disabled}
              >
                {metric.label}
              </button>
            ) : (
              metric.label
            )}
          </dt>
          <dd>{metric.value === null ? 'Unavailable' : metric.value}</dd>
          {metric.hint ? <small>{metric.hint}</small> : null}
        </div>
      ))}
    </dl>
  );
}
