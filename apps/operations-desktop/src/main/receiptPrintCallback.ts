import type { OrderPrintAttempt } from '@tux/application';

type PrintCallback = (success: boolean, failureReason?: string) => void;

/** Driver silence does not prove a receipt failed to reach the printer. */
export function waitForReceiptPrint(
  register: (callback: PrintCallback) => void,
  timeoutMs = 15_000,
): Promise<OrderPrintAttempt> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () =>
        resolve({
          ok: false,
          status: 'UNKNOWN',
          message: 'Receipt print status is unknown. Check the printer before reprinting.',
        }),
      timeoutMs,
    );
    function finish(result: OrderPrintAttempt) {
      clearTimeout(timer);
      resolve(result);
    }
    try {
      register((success, failureReason) =>
        finish(
          success
            ? { ok: true }
            : {
                ok: false,
                message: failureReason || 'The receipt printer rejected the print job.',
              },
        ),
      );
    } catch (error) {
      finish({
        ok: false,
        message: error instanceof Error ? error.message : 'The receipt could not be printed.',
      });
    }
  });
}
