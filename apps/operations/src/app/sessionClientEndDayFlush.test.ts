import { describe, expect, it, vi } from 'vitest';
import { closeBrowserDayAndFlush } from './sessionClient';

describe('browser End Day delivery handoff', () => {
  it('returns pending local close after offline transport without implying server acceptance', async () => {
    const result = {
      ok: true as const,
      value: { businessDayId: 'day', closedAt: '2026-10-25T06:10:00Z', replayed: false },
    };
    await expect(
      closeBrowserDayAndFlush({
        shopId: 'shop' as never,
        input: {} as never,
        closeDay: vi.fn(async () => result as never),
        flushShopOutbox: vi.fn(async () => {
          throw new Error('offline');
        }),
        getPendingCount: vi.fn(async () => 3),
      }),
    ).resolves.toEqual({ ok: true, value: { ...result.value, syncPending: true } });
  });
  it('preserves canonical financial conflict as owner recovery, not routine pending close', async () => {
    const result = {
      ok: true as const,
      value: { businessDayId: 'day', closedAt: '2026-10-25T06:10:00Z', replayed: false },
    };
    const issue = 'End Day financial snapshot changed on another device.';
    await expect(
      closeBrowserDayAndFlush({
        shopId: 'shop' as never,
        input: {} as never,
        closeDay: vi.fn(async () => result as never),
        flushShopOutbox: vi.fn(async () => {}),
        getSyncIssue: vi.fn(async () => issue),
        getPendingCount: vi.fn(async () => 3),
      }),
    ).resolves.toEqual({ ok: true, value: { ...result.value, syncIssue: issue } });
  });
  it('flushes the closed day outbox before returning control to the PIN screen', async () => {
    const order: string[] = [];
    const result = {
      ok: true as const,
      value: {
        businessDayId: '20000000-0000-4000-8000-000000000001',
        closedAt: '2026-10-25T06:10:00.000Z',
        replayed: false,
      },
    };
    const closeDay = vi.fn(async () => {
      order.push('close');
      return result as never;
    });
    const flushShopOutbox = vi.fn(async () => {
      order.push('flush');
    });

    await expect(
      closeBrowserDayAndFlush({
        shopId: '10000000-0000-4000-8000-000000000001' as never,
        input: {} as never,
        closeDay,
        flushShopOutbox,
      }),
    ).resolves.toBe(result);
    expect(order).toEqual(['close', 'flush']);
  });

  it('surfaces a stale canonical purchase projection without claiming remote closure', async () => {
    const issue = 'End Day purchase totals changed on another device. Preserve the outbox.';
    const result = {
      ok: true as const,
      value: { businessDayId: 'day', closedAt: '2026-10-25T06:10:00.000Z', replayed: false },
    };
    await expect(
      closeBrowserDayAndFlush({
        shopId: 'shop' as never,
        input: {} as never,
        closeDay: vi.fn(async () => result as never),
        flushShopOutbox: vi.fn(async () => undefined),
        getSyncIssue: vi.fn(async () => issue),
      }),
    ).resolves.toEqual({ ok: true, value: { ...result.value, syncIssue: issue } });
  });
  it('does not flush when the local End Day commit fails', async () => {
    const result = { ok: false as const, error: { code: 'VALIDATION_ERROR', message: 'blocked' } };
    const flushShopOutbox = vi.fn(async () => undefined);

    await expect(
      closeBrowserDayAndFlush({
        shopId: '10000000-0000-4000-8000-000000000001' as never,
        input: {} as never,
        closeDay: vi.fn(async () => result as never),
        flushShopOutbox,
      }),
    ).resolves.toBe(result);
    expect(flushShopOutbox).not.toHaveBeenCalled();
  });
});
