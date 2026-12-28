import { expect, it } from 'vitest';
import {
  parseManagedDeliveryInput,
  parseManagedOnlineAcceptanceInput,
} from './managedDeliveryCommands';

const orderId = 'c3300000-0000-4000-8000-000000000001';
const reasonCodeId = 'c3300000-0000-4000-8000-000000000002';

it('accepts only exact delivery lifecycle command fields, never client tender or price', () => {
  expect(parseManagedDeliveryInput('DISPATCH_DELIVERY', { orderId })).toEqual({ orderId });
  expect(parseManagedDeliveryInput('MARK_DONE', { orderId })).toEqual({ orderId });
  expect(
    parseManagedDeliveryInput('CANCEL_ORDER', {
      orderId,
      reasonCodeId,
      foodPrepared: false,
      note: null,
    }),
  ).toEqual({ orderId, reasonCodeId, foodPrepared: false, note: null });
  expect(
    parseManagedDeliveryInput('RETURN_DELIVERY', {
      orderId,
      reasonCodeId,
      note: 'Customer not available',
    }),
  ).toEqual({ orderId, reasonCodeId, note: 'Customer not available' });
  expect(() => parseManagedDeliveryInput('MARK_DONE', { orderId, payment: 'Cash' })).toThrow();
  expect(() =>
    parseManagedDeliveryInput('CANCEL_ORDER', {
      orderId,
      reasonCodeId,
      foodPrepared: 'false',
      note: null,
    }),
  ).toThrow();
  expect(() =>
    parseManagedDeliveryInput('RETURN_DELIVERY', { orderId, reasonCodeId, note: '<script>' }),
  ).toThrow();
  expect(() =>
    parseManagedDeliveryInput('RETURN_DELIVERY', { orderId, reasonCodeId: '', note: null }),
  ).toThrow();
});
it('binds only the canonical request and processing reservation identities', () => {
  expect(
    parseManagedOnlineAcceptanceInput({ requestId: orderId, processingOrderId: reasonCodeId }),
  ).toEqual({ requestId: orderId, processingOrderId: reasonCodeId });
  expect(() =>
    parseManagedOnlineAcceptanceInput({
      requestId: orderId,
      processingOrderId: reasonCodeId,
      trustedItems: [],
    }),
  ).toThrow();
  expect(() =>
    parseManagedOnlineAcceptanceInput({ requestId: orderId, processingOrderId: '' }),
  ).toThrow();
});
