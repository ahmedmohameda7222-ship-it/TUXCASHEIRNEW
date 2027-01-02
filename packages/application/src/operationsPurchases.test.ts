import { describe, expect, it, vi } from 'vitest';
import {
  OperationsPurchasesService,
  parseOperationsPurchaseInput,
  purchaseLineTotalMinor,
} from './operationsPurchases';

const draft = {
  commandId: '00000000-0000-4000-8000-000000000001',
  supplierId: null,
  note: null,
  paidFrom: 'CASH',
  lines: [
    {
      inventoryItemId: '00000000-0000-4000-8000-000000000002',
      purchaseUnitLabel: 'kg',
      quantityMicros: 1500000,
      unitCostMinor: 2000,
    },
  ],
};
describe('Operations purchases', () => {
  it('rejects actor and credit supplied by renderer', () => {
    expect(() => parseOperationsPurchaseInput({ ...draft, actorId: 'fake' })).toThrow();
    expect(() => parseOperationsPurchaseInput({ ...draft, paidAmountMinor: 0 })).toThrow();
  });
  it('does not send an old worker form under a changed worker identity', async () => {
    const transport = vi.fn();
    const service = new OperationsPurchasesService(
      async () => ({
        shopId: 'shop',
        sessionId: 'session',
        workerId: 'new-worker',
        businessDayId: 'day',
      }),
      transport,
    );
    await expect(
      service.recordPurchase(draft, { shopId: 'shop', workerId: 'old-worker' }),
    ).rejects.toThrow(/Worker changed/);
    expect(transport).not.toHaveBeenCalled();
  });
  it('uses trusted reconciliation context without reacquiring worker session lock', async () => {
    const identity = vi.fn().mockRejectedValue(new Error('would reacquire lock'));
    const transport = vi.fn().mockResolvedValue({
      shopId: 'shop',
      businessDayId: 'day',
      suppliers: [],
      inventoryItems: [],
      purchases: [],
      purchasePaymentsMinor: 12000,
      purchaseCashPaymentsMinor: 8000,
    });
    const service = new OperationsPurchasesService(identity, transport);
    const context = {
      shopId: 'shop',
      sessionId: 'session',
      workerId: 'worker',
      businessDayId: 'day',
    };
    await expect(service.paymentProjection(context)).resolves.toEqual({
      totalMinor: 12000,
      cashMinor: 8000,
    });
    await expect(
      service.paymentProjection({ ...context, businessDayId: 'wrong' }),
    ).rejects.toThrow();
    expect(identity).not.toHaveBeenCalled();
  });
  it('uses exact minor arithmetic', () => expect(purchaseLineTotalMinor(1500000, 2000)).toBe(3000));
  it('retains the exact total and rejects contradictory display quote', () => {
    const line = {
      ...draft.lines[0]!,
      quantityMicros: 3000000,
      unitCostMinor: 3333,
      totalCostMinor: 10000,
    };
    expect(parseOperationsPurchaseInput({ ...draft, lines: [line] }).lines[0]).toEqual(line);
    expect(purchaseLineTotalMinor(3000000, 3333, 10000)).toBe(10000);
    expect(() =>
      parseOperationsPurchaseInput({ ...draft, lines: [{ ...line, unitCostMinor: 3334 }] }),
    ).toThrow();
  });
  it('binds trusted worker and preserves command id on uncertain retry', async () => {
    const transport = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, purchaseId: 'purchase' });
    const service = new OperationsPurchasesService(
      async () => ({
        shopId: 'shop',
        sessionId: 'session',
        workerId: 'worker',
        businessDayId: 'day',
      }),
      transport,
    );
    await expect(
      service.recordPurchase(draft, { shopId: 'shop', workerId: 'worker' }),
    ).rejects.toThrow();
    await expect(
      service.recordPurchase(draft, { shopId: 'shop', workerId: 'worker' }),
    ).resolves.toEqual({
      ok: true,
      purchaseId: 'purchase',
    });
    expect(transport.mock.calls[0]).toEqual(transport.mock.calls[1]);
    expect(transport.mock.calls[0]?.[2]).toMatchObject({
      workerId: 'worker',
      sessionId: 'session',
      commandId: draft.commandId,
    });
  });
});
