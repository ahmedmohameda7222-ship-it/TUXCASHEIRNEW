import { describe, expect, it } from 'vitest';
import { planManagedAttendance } from './managedAttendancePolicy';
const shopId = '11111111-1111-4111-8111-111111111111',
  dayId = '22222222-2222-4222-8222-222222222222',
  deviceId = '33333333-3333-4333-8333-333333333333',
  phone = '44444444-4444-4444-8444-444444444444',
  workerId = '55555555-5555-4555-8555-555555555555',
  other = '66666666-6666-4666-8666-666666666666',
  sessionId = '77777777-7777-4777-8777-777777777777',
  otherSession = '88888888-8888-4888-8888-888888888888',
  presenceId = '99999999-9999-4999-8999-999999999999',
  otherPresence = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = {
  shopId,
  businessDayId: dayId,
  deviceId,
  admission: 'OPEN' as const,
  canonicalSnapshot: true as const,
  attendances: [{ workerId, workerSessionId: sessionId, ended: false }],
  presences: [
    { presenceId, workerId, workerSessionId: sessionId, deviceId, connection: 'LIVE' as const },
  ],
  unresolvedWorkerIds: [],
};
describe('managed attendance policy', () => {
  it('same-worker secondary login attaches existing attendance without pay mutation, new worker needs primary journal', () => {
    expect(
      planManagedAttendance(
        { ...base, deviceId: phone },
        { kind: 'SIGN_IN', verifiedWorkerId: workerId },
      ).state,
    ).toBe('ATTACH_EXISTING');
    expect(
      planManagedAttendance(
        { ...base, deviceId: phone },
        { kind: 'SIGN_IN', verifiedWorkerId: other },
      ).state,
    ).toBe('PRIMARY_TRANSITION_REQUIRED');
  });
  it('device disconnect and signout while other device remains cannot end pay', () => {
    const s = {
      ...base,
      presences: [
        ...base.presences,
        {
          presenceId: otherPresence,
          workerId,
          workerSessionId: sessionId,
          deviceId: phone,
          connection: 'LIVE' as const,
        },
      ],
    };
    expect(
      planManagedAttendance(s, { kind: 'SIGN_OUT', presenceId, intent: 'DISCONNECT' }).state,
    ).toBe('DISCONNECT_ONLY');
    expect(
      planManagedAttendance(s, { kind: 'SIGN_OUT', presenceId, intent: 'END_SHIFT' }).state,
    ).toBe('DISCONNECT_ONLY');
    expect(
      planManagedAttendance(
        {
          ...s,
          presences: [
            base.presences[0]!,
            { ...s.presences[1]!, connection: 'EXPIRED_UNCONFIRMED' },
          ],
        },
        { kind: 'SIGN_OUT', presenceId, intent: 'END_SHIFT' },
      ).state,
    ).toBe('WAIT_FOR_PRESENCE_CONFIRMATION');
  });
  it('last worker cannot end shift without day close; another live attendance permits writer transition only', () => {
    expect(
      planManagedAttendance(base, { kind: 'SIGN_OUT', presenceId, intent: 'END_SHIFT' }).state,
    ).toBe('END_DAY_REQUIRED');
    const s = {
      ...base,
      attendances: [
        ...base.attendances,
        { workerId: other, workerSessionId: otherSession, ended: false },
      ],
      presences: [
        ...base.presences,
        {
          presenceId: otherPresence,
          workerId: other,
          workerSessionId: otherSession,
          deviceId: phone,
          connection: 'LIVE' as const,
        },
      ],
    };
    expect(
      planManagedAttendance(s, { kind: 'SIGN_OUT', presenceId, intent: 'END_SHIFT' }).state,
    ).toBe('PRIMARY_TRANSITION_REQUIRED');
    expect(
      planManagedAttendance(
        { ...s, unresolvedWorkerIds: [workerId] },
        { kind: 'SIGN_OUT', presenceId, intent: 'END_SHIFT' },
      ).state,
    ).toBe('WAIT_FOR_COMMAND_DRAIN');
  });
  it('switch validates different verified worker and does not create second wage period or end other device wages', () => {
    expect(
      planManagedAttendance(base, { kind: 'SWITCH_WORKER', presenceId, verifiedWorkerId: workerId })
        .state,
    ).toBe('ATTACH_EXISTING');
    expect(
      planManagedAttendance(base, { kind: 'SWITCH_WORKER', presenceId, verifiedWorkerId: other })
        .state,
    ).toBe('PRIMARY_TRANSITION_REQUIRED');
    expect(
      planManagedAttendance(
        {
          ...base,
          attendances: [
            ...base.attendances,
            { workerId: other, workerSessionId: otherSession, ended: true },
          ],
        },
        { kind: 'SWITCH_WORKER', presenceId, verifiedWorkerId: other },
      ).state,
    ).toBe('ATTENDANCE_REVIEW_REQUIRED');
    expect(
      planManagedAttendance(
        { ...base, admission: 'RECOVERY_ONLY' },
        { kind: 'SIGN_IN', verifiedWorkerId: other },
      ).state,
    ).toBe('END_DAY_REQUIRED');
  });
});
