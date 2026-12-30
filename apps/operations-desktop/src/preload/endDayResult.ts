import type {
  ApplicationError,
  EndDayCloseResult,
  EndDayGateResult,
  EndDayPreviewResult,
  Result,
} from '@tux/application';

function assertObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
}

function assertResult(value: unknown, label: string): asserts value is Record<string, unknown> {
  assertObject(value, label);
  if (typeof value['ok'] !== 'boolean') throw new TypeError(`${label}.ok must be boolean.`);
  if (!value['ok']) {
    assertObject(value['error'], `${label}.error`);
    if (
      typeof value['error']['code'] !== 'string' ||
      typeof value['error']['message'] !== 'string'
    ) {
      throw new TypeError(`${label}.error is invalid.`);
    }
  }
}

export function assertEndDayGateResult(value: unknown): EndDayGateResult {
  assertResult(value, 'End Day gate result');
  if (value['ok']) {
    assertObject(value['value'], 'End Day gate');
    const kind = value['value']['kind'];
    if (
      typeof kind !== 'string' ||
      typeof value['value']['businessDayId'] !== 'string' ||
      ![
        'ACTIVE_ORDERS_BLOCKED',
        'UNFINISHED_DRAFT',
        'OTHER_DRAFTS_BLOCKED',
        'PARKED_DRAFTS_BLOCKED',
        'READY',
      ].includes(kind)
    ) {
      throw new TypeError('End Day gate is invalid.');
    }
    if (kind === 'ACTIVE_ORDERS_BLOCKED') {
      const ids = value['value']['activeOrderNos'];
      const labels = value['value']['activeOrderLabels'];
      if (
        !Array.isArray(ids) ||
        (labels !== undefined &&
          (!Array.isArray(labels) ||
            labels.length !== ids.length ||
            !labels.every((label) => typeof label === 'string' && label.trim().length > 0)))
      ) {
        throw new TypeError('End Day Active Orders gate is invalid.');
      }
    }
    if (
      kind === 'PARKED_DRAFTS_BLOCKED' &&
      (!Number.isSafeInteger(value['value']['parkedDraftCount']) ||
        Number(value['value']['parkedDraftCount']) <= 0)
    ) {
      throw new TypeError('End Day parked drafts gate is invalid.');
    }
    if (
      kind === 'OTHER_DRAFTS_BLOCKED' &&
      (!Number.isSafeInteger(value['value']['otherDraftCount']) ||
        Number(value['value']['otherDraftCount']) <= 0)
    )
      throw new TypeError('End Day other drafts gate is invalid.');
    if (kind === 'OTHER_DRAFTS_BLOCKED') {
      const drafts = value['value']['otherDrafts'];
      if (!Array.isArray(drafts) || drafts.length !== value['value']['otherDraftCount'])
        throw new TypeError('End Day reviewed drafts are invalid.');
      for (const draft of drafts) {
        assertObject(draft, 'Reviewed draft');
        if (
          typeof draft['draftScopeId'] !== 'string' ||
          typeof draft['checkoutIntentKey'] !== 'string' ||
          typeof draft['updatedAt'] !== 'string' ||
          !Number.isFinite(Date.parse(draft['updatedAt'])) ||
          !Number.isSafeInteger(draft['revision']) ||
          Number(draft['revision']) < 0 ||
          !Array.isArray(draft['items'])
        )
          throw new TypeError('Reviewed draft identity is invalid.');
        for (const item of draft['items']) {
          assertObject(item, 'Reviewed draft item');
          if (
            typeof item['name'] !== 'string' ||
            !Number.isSafeInteger(item['quantity']) ||
            Number(item['quantity']) < 1
          )
            throw new TypeError('Reviewed draft item is invalid.');
        }
      }
    }
    if (kind === 'READY' && !Array.isArray(value['value']['paymentMethods'])) {
      throw new TypeError('End Day READY gate is invalid.');
    }
  }
  return value as unknown as EndDayGateResult;
}

export function assertEndDayPreviewResult(value: unknown): EndDayPreviewResult {
  assertResult(value, 'End Day preview result');
  if (value['ok']) {
    assertObject(value['value'], 'End Day preview');
    if (
      typeof value['value']['businessDayId'] !== 'string' ||
      typeof value['value']['recognizedSalesMinor'] !== 'number' ||
      typeof value['value']['totalExpensesMinor'] !== 'number' ||
      typeof value['value']['cashExpensesMinor'] !== 'number' ||
      !Array.isArray(value['value']['lines'])
    ) {
      throw new TypeError('End Day preview is invalid.');
    }
  }
  return value as unknown as EndDayPreviewResult;
}

export function assertEndDayCloseResult(value: unknown): EndDayCloseResult {
  assertResult(value, 'End Day close result');
  if (value['ok']) {
    assertObject(value['value'], 'End Day close value');
    if (
      typeof value['value']['businessDayId'] !== 'string' ||
      typeof value['value']['closedAt'] !== 'string' ||
      typeof value['value']['replayed'] !== 'boolean'
    ) {
      throw new TypeError('End Day close value is invalid.');
    }
  }
  return value as unknown as EndDayCloseResult;
}

export function assertEndDayDiscardResult(value: unknown): Result<true, ApplicationError> {
  assertResult(value, 'End Day discard result');
  if (value['ok'] && value['value'] !== true) {
    throw new TypeError('End Day discard result value must be true.');
  }
  return value as unknown as Result<true, ApplicationError>;
}
