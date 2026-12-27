import type { EmployeeDetail, StaffCommandResult, StaffWorkspace } from '@tux/admin-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useAdminSession } from '../auth/useAdminSession';
import { AdminApiError, adminFetch } from '../lib/adminApi';
import { createRetainedCommandIds, isPendingApprovalResult } from '../lib/retainedCommandIds';
import { assertStaffCommandOutcome } from './staffCommandOutcome';

export type StaffApiCommandDraft = Readonly<Record<string, unknown>> & { readonly type: string };
const SECRET_COMMAND_KEY = /(pin|password|passcode|secret|verifier|lookup|salt)/i;
export function staffCommandIntentForRetention(
  draft: StaffApiCommandDraft,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(draft).filter(([key]) => !SECRET_COMMAND_KEY.test(key)));
}
export function staffEphemeralCommandId(draft: StaffApiCommandDraft): string | null {
  return draft.type === 'employee.pin' && typeof draft['commandId'] === 'string'
    ? draft['commandId']
    : null;
}
export function createEphemeralStaffCommandIds(createId: () => string = () => crypto.randomUUID()) {
  const active = new Map<string, string>();
  return {
    forSeed(seed: string) {
      const current = active.get(seed);
      if (current) return current;
      active.set(seed, seed);
      return seed;
    },
    complete(seed: string) {
      active.set(seed, createId());
    },
  };
}
export function staffCommandErrorIsTerminal(error: unknown): boolean {
  return (
    error instanceof AdminApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}
function csrfToken(session: ReturnType<typeof useAdminSession>): string {
  if (session.state.status !== 'authenticated') throw new Error('session_required');
  return session.state.session.csrfToken;
}

export function useStaff(shopId: string | undefined, employeeId: string | null) {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const commandIds = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const ephemeralCommandIds = useMemo(() => createEphemeralStaffCommandIds(), [namespace]);
  const workspaceQuery = useQuery({
    queryKey: ['admin', 'staff', shopId, 'workspace'],
    enabled: Boolean(shopId),
    queryFn: () =>
      adminFetch<StaffWorkspace>(`/api/admin/staff?shopId=${encodeURIComponent(shopId!)}`),
  });
  const detailQuery = useQuery({
    queryKey: ['admin', 'staff', shopId, 'employee', employeeId],
    enabled: Boolean(shopId && employeeId),
    queryFn: () =>
      adminFetch<{ employee: EmployeeDetail }>(
        `/api/admin/staff?shopId=${encodeURIComponent(shopId!)}&employeeId=${encodeURIComponent(employeeId!)}`,
      ).then((r) => r.employee),
  });
  async function postCommand(draft: StaffApiCommandDraft) {
    if (!shopId) throw new Error('concrete_shop_required');
    const intent = staffCommandIntentForRetention(draft);
    const scope = `staff.${draft.type}`;
    const seed = staffEphemeralCommandId(draft);
    const commandId =
      seed === null ? commandIds.forIntent(scope, intent) : ephemeralCommandIds.forSeed(seed);
    try {
      const result = await adminFetch<StaffCommandResult>(
        '/api/admin/staff',
        {
          method: 'POST',
          body: JSON.stringify({
            ...draft,
            commandId,
          }),
        },
        csrfToken(session),
      );
      const accepted = assertStaffCommandOutcome(result);
      if (!isPendingApprovalResult(accepted)) {
        if (seed === null) commandIds.complete(scope, intent);
        else ephemeralCommandIds.complete(seed);
      }
      return accepted;
    } catch (error) {
      if (staffCommandErrorIsTerminal(error)) {
        if (seed === null) commandIds.complete(scope, intent);
        else ephemeralCommandIds.complete(seed);
      }
      throw error;
    }
  }
  const command = useMutation({
    mutationFn: (draft: StaffApiCommandDraft) => postCommand(draft),
    onSuccess: async (result, draft) => {
      const staffKey = ['admin', 'staff', shopId];
      // A fresh versioned profile receipt confirms exactly these non-financial
      // values. Display them now; a slow readback must not extend save latency.
      // Replays, mismatched versions and sensitive commands retain the original
      // authoritative refresh path. Never advance a newer cached revision.
      if (
        draft.type === 'employee.update' &&
        typeof draft.employeeId === 'string' &&
        typeof draft.expectedVersion === 'number' &&
        typeof draft.displayName === 'string' &&
        (typeof draft.phone === 'string' || draft.phone === null) &&
        (typeof draft.hireDate === 'string' || draft.hireDate === null) &&
        (typeof draft.notes === 'string' || draft.notes === null) &&
        result.ok &&
        result.replayed === false &&
        !isPendingApprovalResult(result) &&
        result.employeeId === draft.employeeId &&
        result.profileVersion === draft.expectedVersion + 1
      ) {
        const detailKey = [...staffKey, 'employee', draft.employeeId];
        const workspaceKey = [...staffKey, 'workspace'];
        await queryClient.cancelQueries({ queryKey: staffKey });
        const current = queryClient.getQueryData<EmployeeDetail>(detailKey);
        if (current?.id === draft.employeeId && current.profileVersion === draft.expectedVersion) {
          const profile = {
            displayName: draft.displayName.trim(),
            phone: draft.phone?.trim() || null,
          };
          queryClient.setQueryData<EmployeeDetail>(detailKey, {
            ...current,
            ...profile,
            hireDate: draft.hireDate,
            notes: draft.notes?.trim() || null,
            profileVersion: result.profileVersion,
          });
          queryClient.setQueryData<StaffWorkspace>(workspaceKey, (old) =>
            old
              ? {
                  ...old,
                  employees: {
                    ...old.employees,
                    rows: old.employees.rows.map((row) =>
                      row.id === draft.employeeId ? { ...row, ...profile } : row,
                    ),
                  },
                }
              : old,
          );
          void queryClient.invalidateQueries({ queryKey: staffKey });
          return;
        }
      }
      await queryClient.invalidateQueries({ queryKey: staffKey });
    },
  });
  // Setup is a composed sequence of independently confirmed, idempotent writes.
  // Refetching the whole workspace between steps does not authorize the next step
  // and multiplies network round trips. The caller must reconcile once at the end.
  function reconcileSetup(employee?: EmployeeDetail) {
    if (employee && shopId) {
      queryClient.setQueryData(['admin', 'staff', shopId, 'employee', employee.id], employee);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'staff', shopId, 'workspace'] });
    } else {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'staff', shopId] });
    }
  }
  return { workspaceQuery, detailQuery, command, setupCommand: postCommand, reconcileSetup };
}
