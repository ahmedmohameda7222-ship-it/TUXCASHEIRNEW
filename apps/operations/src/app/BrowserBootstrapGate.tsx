import { type OperationsSessionState } from '@tux/application';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { App, Brand } from './App';
import { createOperationsSessionClient } from './sessionClient';

type ActiveSession = Extract<OperationsSessionState, { status: 'ACTIVE' }>;
type GateState = 'LOADING' | 'PIN_REQUIRED' | 'READY';
// Deliberate loopback fixture build only; real first use is authenticated PIN bootstrap.
const LEGACY_BROWSER_E2E =
  import.meta.env.MODE === 'e2e-browser-fallback' &&
  (window.location.hostname === '127.0.0.1' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname.endsWith('.localhost'));
export function BrowserBootstrapGate() {
  const client = useMemo(() => createOperationsSessionClient(), []);
  const [state, setState] = useState<GateState>(
    window.tuxDesktop !== undefined || LEGACY_BROWSER_E2E ? 'READY' : 'LOADING',
  );
  const [freshSession, setFreshSession] = useState<ActiveSession>();
  const [resumedSession, setResumedSession] = useState<ActiveSession>();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitInFlight = useRef(false);
  useEffect(() => {
    if (window.tuxDesktop !== undefined || LEGACY_BROWSER_E2E) return;
    let cancelled = false;
    void client.getState().then((result) => {
      if (cancelled) return;
      if (result.ok && result.value.status === 'ACTIVE') {
        setResumedSession(result.value);
        setState('READY');
      } else setState('PIN_REQUIRED');
      if (!result.ok) setError(result.error.message);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);
  useEffect(() => {
    if (state === 'PIN_REQUIRED') input.current?.focus();
  }, [state]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitInFlight.current || pin.length === 0) return;
    submitInFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await client.submitPin(pin);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (result.value.status === 'ACTIVE') {
        setFreshSession(result.value);
        setState('READY');
      } else if (result.value.status === 'CONFIGURATION_REQUIRED') {
        setError(
          'Could not load the restaurant configuration. Check your connection and try again.',
        );
      } else setState('READY');
    } catch {
      setError('Sign-in is temporarily unavailable. Try again.');
    } finally {
      submitInFlight.current = false;
      setBusy(false);
      setPin('');
    }
  }
  if (state === 'READY') {
    if (freshSession) return <App initialAuthenticatedSession={freshSession} />;
    if (resumedSession) return <App initialResumedSession={resumedSession} />;
    return <App />;
  }
  if (state === 'LOADING')
    return <main className="loading-shell" aria-label="Loading TUX Operations" />;
  return (
    <main className="entry-shell">
      <section className="entry-card" aria-labelledby="worker-sign-in-title">
        <Brand />
        <h1 id="worker-sign-in-title">TUX Operations</h1>
        <p className="entry-state">Worker sign in</p>
        <form className="pin-form" onSubmit={submit}>
          <label htmlFor="bootstrap-worker-pin">Enter PIN to Sign In</label>
          <input
            id="bootstrap-worker-pin"
            name="bootstrap-worker-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            disabled={busy}
            ref={input}
            aria-describedby={error === null ? undefined : 'bootstrap-pin-error'}
          />
          {error !== null ? (
            <p className="form-error" id="bootstrap-pin-error" role="alert">
              {error}
            </p>
          ) : null}
          <button className="primary-action" type="submit" disabled={busy || pin.length === 0}>
            {busy ? 'Checking…' : 'Sign In'}
          </button>
        </form>
      </section>
    </main>
  );
}
