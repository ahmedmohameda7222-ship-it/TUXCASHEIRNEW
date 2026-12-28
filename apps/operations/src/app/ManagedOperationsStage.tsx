// Actual Operations entry surface, deliberately reachable only in the
// dedicated loopback stage build. No fallback to independent local writes.
import { useEffect, useState, type FormEvent } from 'react';
import { parseEntityId, type ShopId, type BusinessDayId } from '@tux/domain';
import { SecondaryReadyHttpGateway, type CloseStatus } from '@tux/sync';
import { Brand } from './App';
import { ManagedPosWorkspace } from './ManagedPosWorkspace';
type Day = {
  shopId: ShopId;
  deviceId: string;
  businessDayId: string;
  epoch: number;
  requiresPreviousDayClose: boolean;
  sealId: string | null;
  startedAt: string;
};
type Board = Awaited<ReturnType<SecondaryReadyHttpGateway['readManagedPickups']>>;
type Preview = Awaited<ReturnType<SecondaryReadyHttpGateway['previewClose']>>;
type Order = Board['orders'][number];
function managedRejectionMessage(reason: string | null): string {
  switch (reason) {
    case 'STOCK_UNAVAILABLE':
      return 'Not enough stock. Review the cart and submit a new order.';
    case 'STALE_CONFIGURATION':
      return 'The menu changed. Refresh and review the order.';
    case 'BUSINESS_DAY_RECOVERY_REQUIRED':
      return 'Finish the previous Business Day before submitting another order.';
    case 'WORKER_NOT_AUTHORIZED':
      return 'Your sign-in is no longer active. Sign in again.';
    case 'STALE_ORDER_REVISION':
      return 'This order changed. Review its latest status.';
    default:
      return 'This order action could not be completed. Review it and try again.';
  }
}
export function managedStageAllowed(
  mode: string,
  hostname: string,
  explicitStagingFlag?: string,
): boolean {
  return (
    (mode === 'e2e-multidevice-stage' && (hostname === '127.0.0.1' || hostname === 'localhost')) ||
    (mode === 'staging' && explicitStagingFlag === '1')
  );
}
function obj(v: unknown) {
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw new Error('Invalid managed session.');
  return v as Record<string, unknown>;
}
function id(v: unknown) {
  if (typeof v !== 'string') throw new Error('Invalid managed identity.');
  return parseEntityId(v);
}
function day(v: unknown): Day {
  const x = obj(v),
    epoch = x['epoch'],
    startedAt = x['startedAt'],
    overdue = x['requiresPreviousDayClose'];
  if (
    x['writerRole'] !== 'SECONDARY' ||
    typeof epoch !== 'number' ||
    !Number.isSafeInteger(epoch) ||
    epoch < 1 ||
    typeof startedAt !== 'string' ||
    !Number.isFinite(Date.parse(startedAt)) ||
    typeof overdue !== 'boolean'
  )
    throw new Error('No supported managed secondary day. Use the existing primary laptop.');
  return {
    shopId: parseEntityId<ShopId>(id(x['shopId'])),
    deviceId: id(x['deviceId']),
    businessDayId: id(x['businessDayId']),
    epoch,
    startedAt,
    requiresPreviousDayClose: overdue,
    sealId: x['sealId'] === null ? null : id(x['sealId']),
  };
}
async function request(path: string, body: Record<string, unknown>): Promise<unknown> {
  const r = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok)
    throw new Error('Connection or authority unavailable. No local transaction was created.');
  return r.json();
}
async function login(pin: string) {
  // Use the existing PIN bootstrap and HttpOnly cookie mechanism. Do not retain
  // PIN/hash or expose access tokens. Stable browser ID is used by existing app.
  const key = 'tux.operations.device-id.v2';
  let deviceId = localStorage.getItem(key);
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem(key, deviceId);
  }
  const enrolled = obj(
    await request('/api/device-bootstrap', { pin, deviceId, deviceLabel: 'TUX Operations Web' }),
  );
  if (enrolled['deviceId'] !== deviceId) throw new Error('Device enrollment mismatch.');
  const discovered = day(
    await request('/api/operations-multidevice-secondary', { action: 'DISCOVER_MANAGED_DAY' }),
  );
  if (discovered.deviceId !== deviceId || discovered.shopId !== enrolled['shopId'])
    throw new Error('Managed day device scope mismatch.');
  const gateway = new SecondaryReadyHttpGateway({
    sameOrigin: true,
    shopId: discovered.shopId,
    deviceId,
    dayId: discovered.businessDayId,
  });
  const presence = await gateway.login(pin);
  return { day: discovered, gateway, workerSessionId: presence.workerSessionId };
}
function amount(minor: number) {
  return new Intl.NumberFormat('en-EG', { style: 'currency', currency: 'EGP' }).format(minor / 100);
}
function parseMoney(value: string) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value)) throw new Error('Enter each actual count.');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
export function ManagedOperationsStage() {
  const [pin, setPin] = useState(''),
    [session, setSession] = useState<Awaited<ReturnType<typeof login>> | null>(null),
    [screen, setScreen] = useState<'CHOICE' | 'BOARD' | 'POS' | 'CLOSE' | 'CLOSED'>('CHOICE'),
    [board, setBoard] = useState<Board | null>(null),
    [close, setClose] = useState<CloseStatus | null>(null),
    [preview, setPreview] = useState<Preview | null>(null),
    [seal, setSeal] = useState<string | null>(null),
    [counts, setCounts] = useState<Record<string, string>>({}),
    [reasons, setReasons] = useState<Record<string, string>>({}),
    [pending, setPending] = useState<{
      commandId: string;
      orderId: string;
      revision: number;
      configurationVersion: number;
      kind: 'READY' | 'DONE';
    } | null>(null),
    [closing, setClosing] = useState<{
      commandId: string;
      fingerprint: string;
      counts: readonly { paymentMethodId: string; actualMinor: number; varianceReason?: string }[];
    } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  // Foreground-only, serialized authoritative status reads. No mutation is
  // retried automatically: uncertain commands retain their exact identity.
  useEffect(() => {
    if (
      !session ||
      busy ||
      screen === 'CHOICE' ||
      screen === 'POS' ||
      screen === 'CLOSED' ||
      (screen === 'CLOSE' && (!seal || preview || closing))
    )
      return;
    let stopped = false;
    let timer: number;
    async function tick() {
      if (stopped) return;
      if (document.visibilityState !== 'visible') {
        timer = window.setTimeout(tick, 4000);
        return;
      }
      try {
        if (screen === 'BOARD') {
          if (pending) {
            const result = await session!.gateway.status(pending.commandId);
            if (stopped) return;
            if (result.state === 'ACKNOWLEDGED' || result.state === 'REJECTED') {
              const fresh = await session!.gateway.readManagedPickups();
              if (stopped) return;
              setBoard(fresh);
              setPending(null);
              setNotice(
                result.state === 'ACKNOWLEDGED'
                  ? 'Order updated'
                  : managedRejectionMessage(result.reason),
              );
              setError(null);
            }
          } else {
            const fresh = await session!.gateway.readManagedPickups();
            if (!stopped) {
              setBoard(fresh);
              setError(null);
            }
          }
        } else if (screen === 'CLOSE' && seal) {
          const status = await session!.gateway.closeStatus(seal);
          if (stopped) return;
          setClose(status);
          if (status.state === 'JOURNAL_VERIFIED') {
            const values = await session!.gateway.previewClose(seal);
            if (!stopped) setPreview(values);
          }
          if (!stopped) setError(null);
        }
      } catch {
        if (!stopped)
          setError(
            pending
              ? 'Order update not confirmed. Retry the same action.'
              : 'Connection unavailable. Waiting to reconnect.',
          );
      } finally {
        if (!stopped) timer = window.setTimeout(tick, pending ? 1500 : 4000);
      }
    }
    timer = window.setTimeout(tick, pending ? 1000 : 2500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [session, screen, busy, pending, seal, preview, closing]);
  async function doWork(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request could not be verified.');
    } finally {
      setBusy(false);
    }
  }
  async function signIn(e: FormEvent) {
    e.preventDefault();
    await doWork(async () => {
      if (!/^\d{4,12}$/.test(pin)) throw new Error('Enter a valid PIN.');
      try {
        const next = await login(pin);
        setSession(next);
        setSeal(next.day.sealId);
        setScreen(next.day.sealId ? 'CLOSE' : 'CHOICE');
      } finally {
        setPin('');
      }
    });
  }
  async function loadBoard(next = session) {
    if (!next) return;
    setBoard(await next.gateway.readManagedPickups());
  }
  async function chooseContinue() {
    await doWork(async () => {
      await loadBoard();
      setScreen('BOARD');
    });
  }
  async function refreshClose(nextSeal = seal) {
    if (!session || !nextSeal) return;
    const status = await session.gateway.closeStatus(nextSeal);
    setClose(status);
    if (status.state === 'JOURNAL_VERIFIED')
      setPreview(await session.gateway.previewClose(nextSeal));
  }
  async function startClose() {
    await doWork(async () => {
      if (!session) return;
      const next = seal ?? crypto.randomUUID();
      setSeal(next);
      setNotice(null);
      setScreen('CLOSE');
      setClose(await session.gateway.prepareClose(next));
      await refreshClose(next);
    });
  }
  async function submit(order: Order, kind: 'READY' | 'DONE') {
    await doWork(async () => {
      if (!session || !board || pending) return;
      const command = {
        commandId: crypto.randomUUID(),
        orderId: order.id,
        revision: order.revision,
        configurationVersion: board.configurationVersion,
        kind,
      };
      setPending(command);
      await sendCommand(command);
    });
  }
  async function sendCommand(command: NonNullable<typeof pending>) {
    if (!session) return;
    const result =
      command.kind === 'READY'
        ? await session.gateway.submitReady(command)
        : await session.gateway.submitDone(command);
    if (result.state === 'ACKNOWLEDGED' || result.state === 'REJECTED') {
      setPending(null);
      setNotice(
        result.state === 'ACKNOWLEDGED'
          ? 'Confirmed by primary laptop'
          : managedRejectionMessage(result.reason),
      );
      await loadBoard();
    } else setNotice('Waiting for primary laptop.');
  }
  async function finish(e: FormEvent) {
    e.preventDefault();
    await doWork(async () => {
      if (!session || !preview || !seal) return;
      const input = closing ?? {
        commandId: crypto.randomUUID(),
        fingerprint: preview.fingerprint,
        counts: preview.methods.map((m) => ({
          paymentMethodId: m.paymentMethodId,
          actualMinor: parseMoney(counts[m.paymentMethodId] ?? ''),
          ...(reasons[m.paymentMethodId]?.trim()
            ? { varianceReason: reasons[m.paymentMethodId]!.trim() }
            : {}),
        })),
      };
      for (const row of input.counts) {
        const method = preview.methods.find((m) => m.paymentMethodId === row.paymentMethodId);
        if (!method || (row.actualMinor !== method.expectedMinor && !row.varianceReason))
          throw new Error('Enter a variance reason before confirming reconciliation.');
      }
      setClosing(input);
      const result = await session.gateway.finalizeClose({ ...input, sealId: seal });
      if (result.state === 'CLOSED') {
        setNotice(null);
        setScreen('CLOSED');
      }
    });
  }
  if (screen === 'POS' && session && board)
    return (
      <ManagedPosWorkspace
        scope={{
          shopId: session.day.shopId,
          dayId: parseEntityId<BusinessDayId>(session.day.businessDayId),
          deviceId: session.day.deviceId,
          workerSessionId: session.workerSessionId,
        }}
        gateway={session.gateway}
        configurationVersion={board.configurationVersion}
        onBack={() => {
          setScreen('BOARD');
          void loadBoard();
        }}
      />
    );
  return (
    <main className="entry-shell">
      <section className="entry-card managed-operations-stage">
        <Brand />
        {!session ? (
          <form onSubmit={signIn}>
            <h1>Enter PIN to sign in</h1>
            <label>
              Worker PIN
              <input
                autoComplete="off"
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
            </label>
            <button className="primary-action" disabled={busy} type="submit">
              Sign in
            </button>
          </form>
        ) : screen === 'CHOICE' ? (
          <>
            <h1>Business Day is open</h1>
            <p>
              Started{' '}
              {new Date(session.day.startedAt).toLocaleString('en-EG', {
                timeZone: 'Africa/Cairo',
              })}{' '}
              (Cairo)
            </p>
            {!session.day.requiresPreviousDayClose ? (
              <button className="primary-action" disabled={busy} onClick={chooseContinue}>
                Continue existing day
              </button>
            ) : null}
            <button className="primary-action" disabled={busy} onClick={startClose}>
              {session.day.requiresPreviousDayClose
                ? 'End previous day & start new day'
                : 'Create new day'}
            </button>
            <p>The old day must be reconciled before a new day.</p>
          </>
        ) : screen === 'BOARD' ? (
          <>
            <h1>Active orders</h1>
            <button
              className="primary-action"
              disabled={busy || !!pending || !board}
              onClick={() => setScreen('POS')}
            >
              New order
            </button>
            <button className="primary-action" disabled={busy || !!pending} onClick={startClose}>
              End Day
            </button>
            {board?.nextCursor ? <p>Additional orders on the primary laptop.</p> : null}
            {board && board.activeOrderCount > board.orders.length ? (
              <p>Other active orders must be managed on the primary laptop.</p>
            ) : null}
            {board?.orders.map((order) => (
              <article key={order.id}>
                <h2>
                  {order.source === 'POS'
                    ? `POS-${order.posOrderNumber}`
                    : (order.onlineOrderNumber ?? 'Online pickup')}
                </h2>
                <p>{amount(order.totalMinor)}</p>
                <p>
                  {order.source === 'POS'
                    ? 'Counter order'
                    : order.readyForPickup
                      ? 'Ready for pickup'
                      : 'Preparing'}
                </p>
                <button
                  className="primary-action"
                  disabled={
                    busy ||
                    !!pending ||
                    ((order.source === 'POS' || order.readyForPickup) && !order.eligible)
                  }
                  onClick={() =>
                    submit(order, order.source === 'POS' || order.readyForPickup ? 'DONE' : 'READY')
                  }
                >
                  {order.source === 'POS' || order.readyForPickup
                    ? 'Mark done'
                    : 'Ready for pickup'}
                </button>
              </article>
            ))}
            {pending && error ? (
              <>
                <button
                  className="secondary-action"
                  disabled={busy}
                  onClick={() => doWork(() => sendCommand(pending))}
                >
                  Retry same action
                </button>
              </>
            ) : null}
          </>
        ) : screen === 'CLOSE' ? (
          <>
            <h1>End Day</h1>
            {close ? (
              <>
                {close.activeOrderCount ||
                close.pendingCommandCount ||
                close.registeredDraftCount ||
                close.conflictCount ? (
                  <dl className="managed-close-counts">
                    <div>
                      <dt>Active orders</dt>
                      <dd>{close.activeOrderCount}</dd>
                    </div>
                    <div>
                      <dt>Pending actions</dt>
                      <dd>{close.pendingCommandCount}</dd>
                    </div>
                    <div>
                      <dt>Unfinished drafts</dt>
                      <dd>{close.registeredDraftCount}</dd>
                    </div>
                    <div>
                      <dt>Sync conflicts</dt>
                      <dd>{close.conflictCount}</dd>
                    </div>
                  </dl>
                ) : null}
                {!close.primaryProofReceived ? (
                  <p className="managed-sync-note" role="status">
                    Waiting for the primary laptop to finish and sync all local work. No orders have
                    been discarded.
                  </p>
                ) : null}
              </>
            ) : null}
            {error && !close ? (
              <button
                className="secondary-action"
                disabled={busy || !!closing}
                onClick={startClose}
              >
                Retry End Day request
              </button>
            ) : null}
            {preview ? (
              <form onSubmit={finish}>
                <h2>Reconciliation</h2>
                {preview.methods.map((m) => (
                  <div key={m.paymentMethodId}>
                    <label>
                      {m.label} actual count <small>Expected {amount(m.expectedMinor)}</small>
                      <input
                        inputMode="decimal"
                        placeholder="Amount"
                        disabled={!!closing}
                        value={counts[m.paymentMethodId] ?? ''}
                        onChange={(e) =>
                          setCounts({ ...counts, [m.paymentMethodId]: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Variance reason (if different)
                      <input
                        disabled={!!closing}
                        value={reasons[m.paymentMethodId] ?? ''}
                        onChange={(e) =>
                          setReasons({ ...reasons, [m.paymentMethodId]: e.target.value })
                        }
                      />
                    </label>
                  </div>
                ))}
                <button className="primary-action" disabled={busy} type="submit">
                  {closing ? 'Retry exact reconciliation' : 'Confirm End Day'}
                </button>
              </form>
            ) : null}
          </>
        ) : (
          <>
            <h1>Business Day closed</h1>
            <p>Reconciliation confirmed. Start the new day on the primary laptop.</p>
          </>
        )}
        {error ? (
          <p role="alert" className="form-error">
            {error}
          </p>
        ) : null}
        {notice ? <p role="status">{notice}</p> : null}
        {busy ? <p role="status">Verifying with server…</p> : null}
      </section>
    </main>
  );
}
