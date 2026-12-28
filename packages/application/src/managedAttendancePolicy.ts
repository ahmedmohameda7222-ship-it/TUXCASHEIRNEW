/** Pure planner only. Inputs MUST be produced from authenticated canonical
 * device presence + PIN verification, not renderer claims. Wage mutations always
 * require an explicit typed atomic writer command and reconciliation authority. */
export interface ManagedAttendanceSnapshot {
  readonly shopId: string;
  readonly businessDayId: string;
  readonly deviceId: string;
  readonly admission: 'OPEN' | 'RECOVERY_ONLY' | 'FENCED';
  readonly canonicalSnapshot: true;
  readonly attendances: ReadonlyArray<{
    readonly workerId: string;
    readonly workerSessionId: string;
    readonly ended: boolean;
  }>;
  readonly presences: ReadonlyArray<{
    readonly presenceId: string;
    readonly workerId: string;
    readonly workerSessionId: string;
    readonly deviceId: string;
    readonly connection: 'LIVE' | 'REVOKED_CONFIRMED' | 'EXPIRED_UNCONFIRMED';
  }>;
  readonly unresolvedWorkerIds: readonly string[];
}
export type ManagedAttendanceAction =
  | { kind: 'SIGN_IN'; verifiedWorkerId: string }
  | { kind: 'SIGN_OUT'; presenceId: string; intent: 'DISCONNECT' | 'END_SHIFT' }
  | { kind: 'SWITCH_WORKER'; presenceId: string; verifiedWorkerId: string };
export type ManagedAttendancePlan =
  | { state: 'ATTACH_EXISTING'; workerId: string; workerSessionId: string }
  | { state: 'DISCONNECT_ONLY'; presenceId: string }
  | {
      state: 'PRIMARY_TRANSITION_REQUIRED';
      kind: ManagedAttendanceAction['kind'];
      workerId: string;
      workerSessionId: string | null;
      previousPresenceId: string | null;
      previousWorkerSessionId: string | null;
      previousDisposition: 'PRESERVE' | 'END_SHIFT' | null;
    }
  | {
      state:
        | 'ATTENDANCE_REVIEW_REQUIRED'
        | 'WAIT_FOR_PRESENCE_CONFIRMATION'
        | 'WAIT_FOR_COMMAND_DRAIN'
        | 'END_DAY_REQUIRED'
        | 'FENCED';
    };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function planManagedAttendance(
  s: ManagedAttendanceSnapshot,
  a: ManagedAttendanceAction,
): ManagedAttendancePlan {
  const review = { state: 'ATTENDANCE_REVIEW_REQUIRED' } as const;
  if (
    s.canonicalSnapshot !== true ||
    ![s.shopId, s.businessDayId, s.deviceId].every((v) => UUID.test(v)) ||
    s.attendances.some((x) => ![x.workerId, x.workerSessionId].every((v) => UUID.test(v))) ||
    new Set(s.attendances.map((x) => x.workerId)).size !== s.attendances.length ||
    new Set(s.attendances.map((x) => x.workerSessionId)).size !== s.attendances.length ||
    new Set(s.presences.map((x) => x.presenceId)).size !== s.presences.length ||
    s.presences.some(
      (p) =>
        ![p.presenceId, p.deviceId].every((v) => UUID.test(v)) ||
        !s.attendances.some(
          (x) => x.workerId === p.workerId && x.workerSessionId === p.workerSessionId,
        ),
    )
  )
    return review;
  const closeGate = () =>
    s.admission === 'FENCED'
      ? ({ state: 'FENCED' } as const)
      : ({ state: 'END_DAY_REQUIRED' } as const);
  const current =
    a.kind === 'SIGN_IN'
      ? null
      : s.presences.find(
          (p) =>
            p.presenceId === a.presenceId && p.deviceId === s.deviceId && p.connection === 'LIVE',
        );
  if (a.kind !== 'SIGN_IN' && !current) return review;
  if (a.kind === 'SIGN_OUT' && a.intent === 'DISCONNECT')
    return { state: 'DISCONNECT_ONLY', presenceId: a.presenceId };
  if (s.admission !== 'OPEN') return closeGate();
  const target = a.kind === 'SIGN_OUT' ? current!.workerId : a.verifiedWorkerId;
  if (!UUID.test(target)) return review;
  const record = s.attendances.find((x) => x.workerId === target);
  if (record?.ended) return review;
  if (a.kind === 'SIGN_IN' && record)
    return { state: 'ATTACH_EXISTING', workerId: target, workerSessionId: record.workerSessionId };
  if (a.kind === 'SWITCH_WORKER' && current!.workerId === target && record)
    return { state: 'ATTACH_EXISTING', workerId: target, workerSessionId: record.workerSessionId };
  let disposition: 'PRESERVE' | 'END_SHIFT' | null = null;
  if (current) {
    const other = s.presences.filter(
      (p) => p.workerSessionId === current.workerSessionId && p.presenceId !== current.presenceId,
    );
    if (other.some((p) => p.connection === 'LIVE')) {
      if (a.kind === 'SIGN_OUT')
        return { state: 'DISCONNECT_ONLY', presenceId: current.presenceId };
      disposition = 'PRESERVE';
    } else if (other.some((p) => p.connection === 'EXPIRED_UNCONFIRMED'))
      return { state: 'WAIT_FOR_PRESENCE_CONFIRMATION' };
    else if (s.unresolvedWorkerIds.includes(current.workerId))
      return { state: 'WAIT_FOR_COMMAND_DRAIN' };
    else disposition = 'END_SHIFT';
    if (
      a.kind === 'SIGN_OUT' &&
      !s.presences.some(
        (p) =>
          p.connection === 'LIVE' &&
          p.workerId !== target &&
          s.attendances.some((x) => x.workerSessionId === p.workerSessionId && !x.ended),
      )
    )
      return { state: 'END_DAY_REQUIRED' };
  }
  return {
    state: 'PRIMARY_TRANSITION_REQUIRED',
    kind: a.kind,
    workerId: target,
    workerSessionId: record?.workerSessionId ?? null,
    previousPresenceId: current?.presenceId ?? null,
    previousWorkerSessionId: current?.workerSessionId ?? null,
    previousDisposition: disposition,
  };
}
