import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type { SimpleReportArea } from '@tux/admin-contracts';
import { saveNativePdf } from '../app/nativePdfSave';
import { validReportDateRange } from './reportDateRange';

export function ReportExportActions({
  filters,
  shopId,
  csrfToken,
  disabled = false,
}: {
  filters: { area: SimpleReportArea; fromDate: string; toDate: string; category?: string | null };
  shopId: string;
  csrfToken: string | null;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const invalid =
    disabled || !validReportDateRange(filters.fromDate, filters.toDate) || !shopId || !csrfToken;
  async function download() {
    if (invalid || controller.current || !csrfToken) return;
    setError(null);
    setBusy(true);
    const abort = new AbortController();
    controller.current = abort;
    try {
      const response = await fetch('/api/admin/reports', {
        method: 'POST',
        credentials: 'same-origin',
        signal: abort.signal,
        headers: {
          'content-type': 'application/json',
          accept: 'application/pdf',
          'x-tux-admin-csrf': csrfToken,
        },
        body: JSON.stringify({
          view: 'simple-pdf',
          shopId,
          area: filters.area,
          fromDate: filters.fromDate,
          toDate: filters.toDate,
          ...(filters.area === 'products' && filters.category !== undefined
            ? { category: filters.category }
            : {}),
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? 'Report export failed.');
      }
      if (!(response.headers.get('content-type') ?? '').includes('application/pdf'))
        throw new Error('Invalid PDF response from report server.');
      const blob = await response.blob();
      if (!blob.size) throw new Error('Empty PDF response from report server.');
      const fileName = `tux-${filters.area}-${filters.fromDate}-${filters.toDate}.pdf`;
      if (await saveNativePdf(blob, fileName, abort.signal)) return;
      const url = URL.createObjectURL(blob),
        anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(
          cause instanceof Error ? cause.message.replaceAll('_', ' ') : 'Report export failed.',
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <div className="tux-report-export-actions">
      <button
        className="admin-secondary-button"
        type="button"
        disabled={invalid || busy}
        onClick={() => void download()}
      >
        <Download size={18} aria-hidden="true" />
        {busy ? 'Preparing PDF…' : 'Download report PDF'}
      </button>
      {busy ? (
        <button className="admin-secondary-button" onClick={() => controller.current?.abort()}>
          Cancel
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="admin-inline-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
