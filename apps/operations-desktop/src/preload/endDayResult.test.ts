import { describe, expect, it } from 'vitest';
import { assertEndDayGateResult } from './endDayResult';

const dayId = '22222222-2222-4222-8222-222222222222';

describe('End Day preload parked gate', () => {
  it('accepts PARKED_DRAFTS_BLOCKED only with a positive safe parked count', () => {
    expect(
      assertEndDayGateResult({
        ok: true,
        value: { kind: 'PARKED_DRAFTS_BLOCKED', businessDayId: dayId, parkedDraftCount: 2 },
      }),
    ).toEqual({
      ok: true,
      value: { kind: 'PARKED_DRAFTS_BLOCKED', businessDayId: dayId, parkedDraftCount: 2 },
    });
    expect(() =>
      assertEndDayGateResult({
        ok: true,
        value: { kind: 'PARKED_DRAFTS_BLOCKED', businessDayId: dayId, parkedDraftCount: 0 },
      }),
    ).toThrow(TypeError);
  });
  it('accepts paired visible references and preserves legacy numeric-only gates', () => {
    const legacy = { kind: 'ACTIVE_ORDERS_BLOCKED', businessDayId: dayId, activeOrderNos: [1, 2] };
    expect(assertEndDayGateResult({ ok: true, value: legacy })).toEqual({
      ok: true,
      value: legacy,
    });
    const modern = { ...legacy, activeOrderLabels: ['ON-12', 'POS-1'] };
    expect(assertEndDayGateResult({ ok: true, value: modern })).toEqual({
      ok: true,
      value: modern,
    });
    expect(() =>
      assertEndDayGateResult({ ok: true, value: { ...legacy, activeOrderLabels: ['ON-12'] } }),
    ).toThrow(TypeError);
    expect(() =>
      assertEndDayGateResult({ ok: true, value: { ...legacy, activeOrderLabels: ['ON-12', 9] } }),
    ).toThrow(TypeError);
  });
});
