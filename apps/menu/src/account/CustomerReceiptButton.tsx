import { useEffect, useRef, useState } from 'react';
import { ReceiptText, X } from 'lucide-react';
import type { CustomerReceiptOrder, renderOrderReceiptHtml } from '@tux/printing';
import { useCustomerAccount } from './CustomerAccount';
import { accountConfiguration } from './accountContract';
import { awaitTrackingAuthority } from './customerTracking';
import './customerReceipt.css';

const eligible = new Set([
  'PREPARING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);
const config = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});

export function CustomerReceiptButton({
  orderNumber,
  status,
}: {
  orderNumber: string;
  status: string;
}) {
  const account = useCustomerAccount();
  if (!account.verified || account.loading || !account.userId || !eligible.has(status) || !config)
    return null;
  // Changing subject/order/status destroys any old receipt and aborts its read.
  return (
    <ReceiptInstance
      key={account.userId + ':' + orderNumber + ':' + status}
      orderNumber={orderNumber}
      userId={account.userId}
    />
  );
}
function ReceiptInstance({ orderNumber, userId }: { orderNumber: string; userId: string }) {
  const account = useCustomerAccount();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [paper, setPaper] = useState<58 | 80>(() => (window.innerWidth < 380 ? 58 : 80));
  const [receipt, setReceipt] = useState<{
    order: CustomerReceiptOrder;
    render: typeof renderOrderReceiptHtml;
  } | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  const close = () => {
    active.current?.abort();
    active.current = null;
    setReceipt(null);
    setBusy(false);
    setError('');
    dialog.current?.close();
  };
  const open = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    dialog.current?.showModal();
    setBusy(true);
    setError('');
    setReceipt(null);
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const token = await awaitTrackingAuthority(
        account.getVerifiedAccessToken(userId),
        controller.signal,
      );
      const response = await fetch(
        config!.url + '/rest/v1/rpc/read_tux_menu_customer_thermal_receipt_v1',
        {
          method: 'POST',
          headers: {
            apikey: config!.key,
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          cache: 'no-store',
          body: JSON.stringify({ p_order_number: orderNumber }),
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new Error('receipt');
      const raw: unknown = await response.json();
      // Reconfirm the same session before allowing any sensitive DOM output.
      await awaitTrackingAuthority(account.getVerifiedAccessToken(userId), controller.signal);
      const { parseCustomerReceipt, renderOrderReceiptHtml } = await awaitTrackingAuthority(
        import('@tux/printing'),
        controller.signal,
      );
      controller.signal.throwIfAborted();
      if (active.current !== controller) return;
      if (raw === null) {
        setError('The receipt is not available yet. Check the latest order status and try again.');
        return;
      }
      setReceipt({
        order: parseCustomerReceipt(raw, orderNumber).order,
        render: renderOrderReceiptHtml,
      });
    } catch {
      if (active.current === controller) setError('Could not load your receipt. Please try again.');
    } finally {
      clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="outline tux-customer-receipt-button"
        onClick={() => void open()}
      >
        <ReceiptText size={17} aria-hidden="true" /> Receipt
      </button>
      <dialog
        ref={dialog}
        className="tux-customer-receipt-dialog"
        aria-label="Order receipt"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClose={() => {
          trigger.current?.focus();
        }}
      >
        <div className="tux-customer-receipt-head">
          <h2>Receipt</h2>
          <button type="button" onClick={close} aria-label="Close receipt">
            <X size={20} />
          </button>
        </div>
        {busy && <p role="status">Loading receipt…</p>}
        {error && <p role="alert">{error}</p>}
        {receipt && (
          <>
            <label className="tux-customer-receipt-paper">
              Paper width{' '}
              <select
                value={paper}
                onChange={(event) => setPaper(event.target.value === '58' ? 58 : 80)}
              >
                <option value="58">58 mm</option>
                <option value="80">80 mm</option>
              </select>
            </label>
            <iframe
              title="TUX thermal receipt"
              sandbox=""
              srcDoc={receipt.render(receipt.order, { paperWidthMm: paper })}
            />
          </>
        )}
      </dialog>
    </>
  );
}
