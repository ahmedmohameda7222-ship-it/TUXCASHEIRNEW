import { expect, it } from 'vitest';
import {
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type WorkerSessionId,
} from '@tux/domain';
import { prepareVerifiedPrimaryPurchase } from './primaryPurchaseCommand';
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = {
  shopId: parseEntityId<ShopId>(id(1)),
  businessDayId: parseEntityId<BusinessDayId>(id(2)),
  writerDeviceId: parseEntityId<DeviceId>(id(3)),
  writerEpoch: 2,
  activationId: id(4),
  workerId: parseEntityId<WorkerId>(id(5)),
  workerSessionId: parseEntityId<WorkerSessionId>(id(6)),
};
const input = {
  commandId: id(7),
  supplierId: null,
  note: 'fixture',
  paidFrom: 'CASH',
  lines: [
    {
      inventoryItemId: id(8),
      purchaseUnitLabel: 'g',
      quantityMicros: 150000000,
      unitCostMinor: 50,
    },
  ],
};
const workspace = {
  shopId: scope.shopId,
  businessDayId: scope.businessDayId,
  suppliers: [],
  inventoryItems: [
    {
      id: id(8),
      name: 'Beef',
      unitLabel: 'kg',
      purchaseUnits: [{ label: 'g', baseMicrosPerPurchaseUnit: 1000 }],
    },
  ],
  purchases: [],
};
it('uses canonical workspace unit factor and existing fully-paid parser, never invents or changes price', () => {
  expect(prepareVerifiedPrimaryPurchase(input, scope, workspace)).toEqual({
    ...scope,
    input: { ...input, paidFrom: 'CASH' },
    expectedUnitFactors: [{ inventoryItemId: id(8), factorMicros: 1000 }],
  });
  expect(() =>
    prepareVerifiedPrimaryPurchase({ ...input, paidAmountMinor: 1 }, scope, workspace),
  ).toThrow();
  expect(() =>
    prepareVerifiedPrimaryPurchase({ ...input, supplierId: id(9) }, scope, workspace),
  ).toThrow(/supplier/i);
  expect(() =>
    prepareVerifiedPrimaryPurchase(
      { ...input, lines: [...input.lines, ...input.lines] },
      scope,
      workspace,
    ),
  ).toThrow(/duplicate/i);
  expect(() =>
    prepareVerifiedPrimaryPurchase(input, scope, { ...workspace, businessDayId: id(9) }),
  ).toThrow(/day/i);
  expect(() =>
    prepareVerifiedPrimaryPurchase(
      { ...input, lines: [{ ...input.lines[0]!, purchaseUnitLabel: 'bag' }] },
      scope,
      workspace,
    ),
  ).toThrow(/unit/i);
});
