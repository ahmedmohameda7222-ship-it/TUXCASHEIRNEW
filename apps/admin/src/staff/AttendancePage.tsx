import type { EmployeeDetail } from '@tux/admin-contracts';
import { useState } from 'react';
import { estimateStaffMonth } from '@tux/domain';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { businessLocalDateTimeToIso, formatBusinessDateTime } from './businessTime';
import type { StaffApiCommandDraft } from './useStaff';
function duration(minutes: number) {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const dateOf = (value: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
function time(value: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}
const eventLabel = (type: string) => (type === 'SESSION_START' ? 'Clock in' : 'Clock out');
export function AttendancePage({
  employee,
  shopId,
  canManage,
  onVerifiedCommand,
}: {
  employee: EmployeeDetail;
  shopId: string;
  canManage: boolean;
  onVerifiedCommand(command: StaffApiCommandDraft): Promise<unknown>;
}) {
  const [month, setMonth] = useState(dateOf(new Date().toISOString()).slice(0, 7)),
    [open, setOpen] = useState(false),
    [eventId, setEventId] = useState(''),
    [correctedAt, setCorrectedAt] = useState(''),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const events = employee.attendanceEvents.filter((event) => event.shopId === shopId);
  const summaries = employee.attendanceSummaries
    .filter(
      (s) =>
        s.shopId === shopId &&
        s.actualStartsAt &&
        (s.businessDayStartedAt
          ? dateOf(s.businessDayStartedAt)
          : dateOf(s.actualStartsAt)
        ).startsWith(month),
    )
    .sort((a, b) => (b.actualStartsAt ?? '').localeCompare(a.actualStartsAt ?? ''));
  const attendance = estimateStaffMonth({
    month,
    shopId,
    attendanceSummaries: employee.attendanceSummaries,
    compensation: employee.compensation,
    payments: employee.payments,
  });
  const worked = attendance.workedMinutes,
    dayCount = attendance.workedDays;
  return (
    <section className="admin-staff-detail-body" aria-label="Attendance">
      <div className="admin-staff-section-heading">
        <h3>Attendance</h3>
        <label className="admin-field">
          <span className="sr-only">Attendance month</span>
          <input
            aria-label="Attendance month"
            type="month"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
        </label>
      </div>
      <AdminMetricStrip
        compact
        label="Attendance summary"
        metrics={[
          { id: 'days', label: 'Worked days', value: dayCount },
          { id: 'hours', label: 'Hours worked', value: duration(worked) },
        ]}
      />
      {summaries.length === 0 ? (
        <p className="admin-staff-muted">No attendance recorded for this month.</p>
      ) : (
        <ul className="admin-staff-record-list">
          {summaries.map((s) => (
            <li key={s.workerSessionId ?? `${s.actualStartsAt}:${s.actualEndsAt}`}>
              <div>
                <strong>{dateOf(s.businessDayStartedAt ?? s.actualStartsAt!)}</strong>
                <small>
                  In {time(s.actualStartsAt!)} · Out {s.actualEndsAt ? time(s.actualEndsAt) : '—'}
                </small>
              </div>
              <strong>
                {s.actualEndsAt ? duration(s.actualWorkedMinutes ?? s.workedMinutes) : 'On shift'}
              </strong>
            </li>
          ))}
        </ul>
      )}
      {canManage && events.length > 0 ? (
        <button
          className="admin-secondary-button"
          type="button"
          onClick={() => {
            setEventId(events[0]!.id);
            setOpen(true);
            setError(null);
          }}
        >
          Correct attendance
        </button>
      ) : null}
      <AdminDialog
        open={open}
        variant="sheet"
        title="Correct attendance"
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !eventId || !correctedAt || !reason.trim()) return;
            setBusy(true);
            setError(null);
            try {
              await onVerifiedCommand({
                type: 'attendance.correct',
                attendanceEventId: eventId,
                shopId,
                correctedOccurredAt: businessLocalDateTimeToIso(correctedAt),
                reason: reason.trim(),
              });
              setOpen(false);
              setCorrectedAt('');
              setReason('');
            } catch (e) {
              setError(
                e instanceof Error
                  ? e.message.replaceAll('_', ' ')
                  : 'Could not correct attendance.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="admin-field">
            <span>Attendance event</span>
            <select value={eventId} onChange={(e) => setEventId(e.target.value)}>
              {events.map((event) => (
                <option key={event.id} value={event.id}>
                  {eventLabel(event.eventType)} · {formatBusinessDateTime(event.occurredAt)}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Corrected time (Cairo)</span>
            <input
              type="datetime-local"
              value={correctedAt}
              onChange={(e) => setCorrectedAt(e.target.value)}
              required
            />
          </label>
          <label className="admin-field">
            <span>Reason</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why are you correcting this time?"
              required
            />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              className="admin-primary-button"
              type="submit"
              disabled={busy || !eventId || !correctedAt || !reason.trim()}
            >
              {busy ? 'Saving…' : 'Save correction'}
            </button>
          </div>
        </form>
      </AdminDialog>
    </section>
  );
}
