import { PasswordField } from './PasswordField';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { assertCustomerSessionAbsent, useCustomerAccount } from './CustomerAccount';
import { accountConfiguration } from './accountContract';
import { awaitWithAbort } from '@/lib/await-with-abort';
import { captureEmailAction, type EmailAction } from './emailActionContract';
import './account.css';
import './account-result.css';

// Static import runs during application initialization, before mounting providers.
// The secret never reaches SDK URL detection, analytics, browser history or DOM.
let pendingAction =
  typeof window === 'undefined'
    ? null
    : captureEmailAction(window.location, (path) =>
        window.history.replaceState(window.history.state, '', path),
      );
function takeAction() {
  const value = pendingAction;
  pendingAction = null;
  return value;
}
const config = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});
type Grant = { client: SupabaseClient; session: Session };
const timeoutMs = 15000;
const invalid =
  'This email link is invalid, expired or already used. Request a new email and try again.';

export function EmailActionPanel() {
  const account = useCustomerAccount();
  const [action, setAction] = useState<EmailAction | null>(takeAction);
  const [grant, setGrant] = useState<Grant | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<'signup' | 'recovery' | null>(null);
  const [confirmedSubject, setConfirmedSubject] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const active = useRef<AbortController | null>(null);
  const recoveryGrant = useRef<Grant | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      const old = recoveryGrant.current;
      recoveryGrant.current = null;
      if (old) void old.client.auth.signOut({ scope: 'local' }).catch(() => undefined);
    };
  }, []);
  const clearGrant = () => {
    const old = recoveryGrant.current;
    recoveryGrant.current = null;
    setGrant(null);
    setPassword('');
    setConfirmation('');
    if (old) void old.client.auth.signOut({ scope: 'local' }).catch(() => undefined);
  };
  // An unrelated account appearing in another tab cannot receive a recovery
  // session or stale response. The ephemeral API client never touches main auth.
  useEffect(() => {
    if (account.email && !success) {
      active.current?.abort();
      active.current = null;
      setBusy(false);
      setAction(null);
      clearGrant();
      setError('Another account is signed in. Sign out, then open the email link again.');
    }
  }, [account.email, success]);

  async function verifiedSession(client: SupabaseClient, session: Session, signal: AbortSignal) {
    const { data, error } = await awaitWithAbort(client.auth.getUser(session.access_token), signal);
    if (
      error ||
      !data.user ||
      data.user.id !== session.user.id ||
      !data.user.email_confirmed_at ||
      !data.user.email
    )
      throw new Error('invalid_session');
    return data.user;
  }
  function begin() {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return {
      controller,
      finish: () => {
        clearTimeout(timer);
        if (isCurrent(controller)) {
          active.current = null;
          setBusy(false);
        }
      },
    };
  }
  function isCurrent(controller: AbortController) {
    return mounted.current && active.current === controller;
  }
  function live(controller: AbortController) {
    return isCurrent(controller) && !controller.signal.aborted;
  }
  async function verify() {
    if (!config || !action || busy || active.current || account.loading || account.email) return;
    const candidate = action;
    setAction(null);
    const { controller, finish } = begin();
    let client: SupabaseClient | null = null;
    try {
      await awaitWithAbort(assertCustomerSessionAbsent(), controller.signal);
      const { createClient } = await awaitWithAbort(
        import('@supabase/supabase-js'),
        controller.signal,
      );
      // A different client/storage key, no persisted or broadcast auth, no URL
      // detection, no refresh. OTP verification never sets main SDK session.
      client = createClient(config.url, config.key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
          storageKey: 'tux-email-action-ephemeral-v1',
        },
        global: {
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              cache: 'no-store',
              signal: controller.signal,
              referrerPolicy: 'no-referrer',
            }),
        },
      });
      const { data, error } = await awaitWithAbort(
        client.auth.verifyOtp({ token_hash: candidate.tokenHash, type: candidate.type }),
        controller.signal,
      );
      if (error || !data.session || !data.user || data.user.id !== data.session.user.id)
        throw new Error('invalid_link');
      const verified = await verifiedSession(client, data.session, controller.signal);
      await awaitWithAbort(assertCustomerSessionAbsent(), controller.signal);
      if (!live(controller)) {
        void client.auth.signOut({ scope: 'local' }).catch(() => undefined);
        return;
      }
      if (candidate.type === 'signup') {
        // Email is verified by Auth, but require normal credentials to sign in.
        setConfirmedSubject(verified.id);
        setSuccess('signup');
        void client.auth.signOut({ scope: 'local' }).catch(() => undefined);
      } else {
        const next = { client, session: data.session };
        recoveryGrant.current = next;
        setGrant(next);
      }
    } catch {
      if (isCurrent(controller)) {
        setError(
          controller.signal.aborted
            ? 'Could not verify your email link. Request a new email and try again.'
            : invalid,
        );
      }
      if (client) void client.auth.signOut({ scope: 'local' }).catch(() => undefined);
    } finally {
      finish();
    }
  }
  async function reset(event: FormEvent) {
    event.preventDefault();
    const candidate = recoveryGrant.current;
    if (!config || !candidate || candidate !== grant || busy || active.current || account.email)
      return;
    if (password.length < 8) {
      setError('Choose a password with at least 8 characters.');
      return;
    }
    if (password !== confirmation) {
      setError('Passwords do not match.');
      return;
    }
    const { controller, finish } = begin();
    try {
      await awaitWithAbort(assertCustomerSessionAbsent(), controller.signal);
      // Use the immutable recovery access token, not mutable main SDK storage.
      const authority = await fetch(config.url + '/auth/v1/user', {
        method: 'GET',
        headers: { apikey: config.key, Authorization: 'Bearer ' + candidate.session.access_token },
        cache: 'no-store',
        signal: controller.signal,
        referrerPolicy: 'no-referrer',
      });
      if (!authority.ok) throw new Error('invalid_recovery');
      const user: unknown = await authority.json();
      if (
        !user ||
        typeof user !== 'object' ||
        !('id' in user) ||
        user.id !== candidate.session.user.id ||
        !('email_confirmed_at' in user) ||
        typeof user.email_confirmed_at !== 'string'
      )
        throw new Error('invalid_recovery');
      await awaitWithAbort(assertCustomerSessionAbsent(), controller.signal);
      if (!live(controller) || recoveryGrant.current !== candidate) return;
      const response = await fetch(config.url + '/auth/v1/user', {
        method: 'PUT',
        headers: {
          apikey: config.key,
          Authorization: 'Bearer ' + candidate.session.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password }),
        cache: 'no-store',
        signal: controller.signal,
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('reset_failed');
      if (!live(controller) || recoveryGrant.current !== candidate) return;
      clearGrant();
      setSuccess('recovery');
    } catch {
      if (isCurrent(controller)) {
        clearGrant();
        setError(
          'Could not update your password. Sign in if it changed, or request a new reset email.',
        );
      }
    } finally {
      finish();
    }
  }
  return (
    <main className="tux-account">
      <section className="tux-account-card" aria-label="Email account security">
        <h1 className={success ? 'tux-account-verified-heading' : undefined}>
          {success === 'signup'
            ? 'Your account has been successfully verified'
            : success === 'recovery'
              ? 'Password updated'
              : grant
                ? 'Choose a new password'
                : action?.type === 'signup'
                  ? 'Confirm your email'
                  : 'Account security'}
        </h1>
        {error && (
          <p role="alert" className="tux-account-alert">
            {error}
          </p>
        )}
        {busy && <p role="status">Please wait…</p>}
        {success && (
          <p role="status">
            {success === 'signup'
              ? 'Your email is verified. Sign in to your TUX account.'
              : 'Your password is updated. Sign in with your new password.'}
          </p>
        )}
        {!config && !error && !success && (
          <p role="alert" className="tux-account-alert">
            Customer accounts are currently unavailable.
          </p>
        )}
        {config && action && !busy && !error && !success && (
          <>
            <p>
              {action.type === 'signup'
                ? 'Confirm your email to finish setting up your TUX account.'
                : 'Continue to choose a new password for your TUX account.'}
            </p>
            <button
              type="button"
              className="tux-account-primary"
              disabled={account.loading || !account.configured || Boolean(account.email)}
              onClick={() => void verify()}
            >
              {action.type === 'signup' ? 'Confirm email' : 'Continue'}
            </button>
          </>
        )}
        {grant && !success && (
          <form className="tux-account-form grid gap-3" onSubmit={(event) => void reset(event)}>
            <PasswordField
              label="New password"
              required
              autoComplete="new-password"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
            <PasswordField
              label="Confirm password"
              required
              autoComplete="new-password"
              minLength={8}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              disabled={busy}
            />
            <button type="submit" className="tux-account-primary" disabled={busy}>
              Update password
            </button>
          </form>
        )}
        {!action && !grant && !success && !error && !busy && config && (
          <p role="alert" className="tux-account-alert">
            {invalid}
          </p>
        )}
        {!busy &&
          (success && account.email ? (
            success === 'signup' && account.verified && account.userId === confirmedSubject ? (
              <Link href="/account" className="tux-account-primary">
                My account
              </Link>
            ) : (
              <>
                <p role="status">
                  Another account is signed in. Sign out before signing in to this account.
                </p>
                <Link href="/menu" className="tux-account-outline">
                  Back to menu
                </Link>
              </>
            )
          ) : (
            <Link
              href="/account"
              className={success ? 'tux-account-primary' : 'tux-account-outline'}
            >
              {success === 'signup' ? 'Back to login' : success ? 'Sign in' : 'My account'}
            </Link>
          ))}
      </section>
    </main>
  );
}
