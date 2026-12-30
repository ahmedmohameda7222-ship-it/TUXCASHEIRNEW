/** The receipt outcome is not the committed order outcome. */
export function onlinePrintNotice(warnings: readonly string[]): string | null {
  if (warnings.includes('PRINT_STATUS_UNKNOWN')) {
    return 'Order saved. Receipt print status is unknown. Check the printer before reprinting.';
  }
  if (warnings.includes('PRINT_FAILED')) {
    return 'Order saved. Receipt not printed. Check the printer and reprint from this order.';
  }
  return null;
}
