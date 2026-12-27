import { describe, expect, it } from 'vitest';
import { adminIsoTimestamp } from './adminValidation';

describe('Admin timestamp compatibility after validation-library upgrade', () => {
  it.each([
    '2026-12-27T09:00Z',
    '2026-12-27T09:00:00Z',
    '2026-12-27T09:00:00.123456Z',
    '2026-12-27T09:00:00+0100',
    '2026-12-27T09:00+01:00',
  ])('accepts and preserves previously valid timestamps: %s', (value) => {
    expect(adminIsoTimestamp(true).parse(value)).toBe(value);
  });

  it.each([
    '2026-12-27T09:00:00+99:99',
    '2026-02-29T09:00:00Z',
    '2026-12-27T24:00:00Z',
    '2026-12-27T09:00:00',
  ])('rejects invalid timezone, clock, and calendar values: %s', (value) => {
    expect(adminIsoTimestamp(true).safeParse(value).success).toBe(false);
  });

  it('retains the UTC-only boundary when timezone offsets are not enabled', () => {
    expect(adminIsoTimestamp().safeParse('2026-12-27T09:00Z').success).toBe(true);
    expect(adminIsoTimestamp().safeParse('2026-12-27T09:00+01:00').success).toBe(false);
  });
});
