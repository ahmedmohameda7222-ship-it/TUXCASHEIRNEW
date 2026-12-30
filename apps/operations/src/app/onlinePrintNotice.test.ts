import { describe, expect, it } from 'vitest';
import { onlinePrintNotice } from './onlinePrintNotice';
describe('accepted online order printing', () => {
  it('does not present a successfully committed order as failed if the printer failed', () => {
    expect(onlinePrintNotice(['PRINT_FAILED'])).toContain('Order saved');
    expect(onlinePrintNotice(['PRINT_FAILED'])).toContain('not printed');
    expect(onlinePrintNotice(['PRINT_STATUS_UNKNOWN'])).toContain('Check the printer');
    expect(onlinePrintNotice(['DRAFT_RESET_FAILED'])).toBeNull();
    expect(onlinePrintNotice([])).toBeNull();
  });
});
