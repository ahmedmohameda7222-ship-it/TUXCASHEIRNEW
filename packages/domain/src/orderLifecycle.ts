import { DomainInvariantError } from './errors.js';
import type { WorkerId } from './ids.js';
import type { OrderLifecycleSnapshot, OrderReasonCodeSnapshot, OrderSnapshot } from './models.js';
import type { Instant } from './time.js';

export const DONE_UNDO_WINDOW_MS = 8_000;

export function orderLifecycle(order: OrderSnapshot): OrderLifecycleSnapshot {
  return (
    order.lifecycle ?? {
      revision: 0,
      doneAt: null,
      cancellation: null,
      returned: null,
    }
  );
}

function nextRevision(order: OrderSnapshot): number {
  const next = orderLifecycle(order).revision + 1;
  if (!Number.isSafeInteger(next) || next <= 0) {
    throw new DomainInvariantError('Order operational revision overflowed its safe range.');
  }
  return next;
}

export function dispatchDeliveryOrder(order: OrderSnapshot, at: Instant): OrderSnapshot {
  if (
    order.status !== 'ACTIVE' ||
    order.fulfillment.behavior !== 'DELIVERY' ||
    orderLifecycle(order).dispatchedAt != null
  ) {
    throw new DomainInvariantError('Only a pending active Delivery order can go Out for delivery.');
  }
  return {
    ...order,
    lifecycle: { ...orderLifecycle(order), revision: nextRevision(order), dispatchedAt: at },
  };
}
export function markOnlinePickupReady(order: OrderSnapshot, at: Instant): OrderSnapshot {
  const current = orderLifecycle(order);
  if (
    order.source !== 'ONLINE' ||
    order.fulfillment.behavior !== 'TAKE_AWAY' ||
    order.status !== 'ACTIVE' ||
    current.readyForPickupAt != null ||
    current.dispatchedAt != null ||
    current.doneAt != null ||
    current.cancellation != null ||
    current.returned != null
  )
    throw new DomainInvariantError(
      'Only a preparing online pickup order can be marked Ready for pickup.',
    );
  return {
    ...order,
    lifecycle: { ...current, revision: nextRevision(order), readyForPickupAt: at },
  };
}
export function markOrderDone(order: OrderSnapshot, at: Instant): OrderSnapshot {
  if (order.status !== 'ACTIVE') {
    throw new DomainInvariantError('Only an ACTIVE order can be marked Done.');
  }
  const current = orderLifecycle(order);
  if (
    order.source === 'ONLINE' &&
    order.fulfillment.behavior === 'TAKE_AWAY' &&
    current.readyForPickupAt == null
  )
    throw new DomainInvariantError(
      'Mark the online order Ready for pickup before recording settlement.',
    );
  if (order.fulfillment.behavior === 'DELIVERY' && current.dispatchedAt == null)
    throw new DomainInvariantError('Mark the order Out for delivery before recording settlement.');
  return {
    ...order,
    status: 'DONE',
    lifecycle: {
      ...current,
      revision: nextRevision(order),
      doneAt: at,
    },
  };
}

export function canUndoOrderDone(order: OrderSnapshot, now: Instant): boolean {
  if (order.status !== 'DONE') return false;
  const doneAt = orderLifecycle(order).doneAt;
  if (doneAt === null) return false;
  const elapsed = Date.parse(now) - Date.parse(doneAt);
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= DONE_UNDO_WINDOW_MS;
}

export function undoOrderDone(order: OrderSnapshot): OrderSnapshot {
  if (order.status !== 'DONE' || orderLifecycle(order).doneAt === null) {
    throw new DomainInvariantError('Only a recently completed order can be returned to ACTIVE.');
  }
  const current = orderLifecycle(order);
  return {
    ...order,
    status: 'ACTIVE',
    lifecycle: {
      ...current,
      revision: nextRevision(order),
      doneAt: null,
    },
  };
}

export function cancelActiveOrder(
  order: OrderSnapshot,
  input: {
    readonly at: Instant;
    readonly workerId: WorkerId;
    readonly workerName: string;
    readonly foodPrepared: boolean;
    readonly reason: string;
    readonly reasonCode?: OrderReasonCodeSnapshot;
    readonly note?: string;
  },
): OrderSnapshot {
  if (order.status !== 'ACTIVE') {
    throw new DomainInvariantError('Only an ACTIVE order can be cancelled.');
  }
  if (orderLifecycle(order).dispatchedAt != null)
    throw new DomainInvariantError(
      'An out-for-delivery order must be marked Delivery Failed if unsuccessful.',
    );
  if (input.reasonCode !== undefined && input.reasonCode.family !== 'CANCELLATION') {
    throw new DomainInvariantError('Configured cancellation reason must belong to CANCELLATION.');
  }
  const reason = (input.reasonCode?.label ?? input.reason).trim();
  if (reason.length === 0) {
    throw new DomainInvariantError('Cancellation reason is required.');
  }
  const note = input.note?.trim() ?? '';
  const current = orderLifecycle(order);
  return {
    ...order,
    status: 'CANCELLED',
    lifecycle: {
      ...current,
      revision: nextRevision(order),
      doneAt: null,
      cancellation: {
        at: input.at,
        workerId: input.workerId,
        workerName: input.workerName,
        foodPrepared: input.foodPrepared,
        stockRestored: !input.foodPrepared,
        reason,
        ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
        ...(note.length > 0 ? { note } : {}),
      },
    },
  };
}

export function returnFailedDelivery(
  order: OrderSnapshot,
  input: {
    readonly at: Instant;
    readonly workerId: WorkerId;
    readonly workerName: string;
    readonly reason: string;
    readonly reasonCode?: OrderReasonCodeSnapshot;
    readonly note?: string;
  },
): OrderSnapshot {
  if (
    order.fulfillment.behavior !== 'DELIVERY' ||
    (order.status !== 'DONE' &&
      !(order.status === 'ACTIVE' && orderLifecycle(order).dispatchedAt != null))
  ) {
    throw new DomainInvariantError(
      'Only an Out for delivery or DONE Delivery order can be marked Delivery Failed.',
    );
  }
  if (input.reasonCode !== undefined && input.reasonCode.family !== 'REFUND_RETURN') {
    throw new DomainInvariantError('Configured return reason must belong to REFUND_RETURN.');
  }
  const reason = (input.reasonCode?.label ?? input.reason).trim();
  if (reason.length === 0) {
    throw new DomainInvariantError('Delivery Failed reason is required.');
  }
  const note = input.note?.trim() ?? '';
  const current = orderLifecycle(order);
  return {
    ...order,
    status: 'RETURNED',
    lifecycle: {
      ...current,
      revision: nextRevision(order),
      doneAt: current.doneAt,
      returned: {
        at: input.at,
        workerId: input.workerId,
        workerName: input.workerName,
        reason,
        ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
        ...(note.length > 0 ? { note } : {}),
      },
    },
  };
}
