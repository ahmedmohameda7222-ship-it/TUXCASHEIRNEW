import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { useCustomerAccount } from './CustomerAccount';
import './account.css';
import { ChangePasswordCard } from './ChangePasswordCard';
import { PasswordField } from './PasswordField';
import { SavedAddresses } from './SavedAddresses';
import { DeleteAccountCard } from './DeleteAccountCard';
import {
  accountDeletionEnabled,
  deletionStatus,
  forgetDeletionAttempt,
  readDeletionAttempt,
} from './accountDeletion';
import { forgetAccountTrackedOrders } from '@/lib/order-tracking';

type Mode = 'signin' | 'signup' | 'reset';
const errorMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : 'Something went wrong. Please try again.';

export function CustomerAccountPanel() {
  const account = useCustomerAccount();
  const [mode, setMode] = useState<Mode>(() =>
    window.location.pathname === '/account/reset' ? 'reset' : 'signin',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [signupEmail, setSignupEmail] = useState<string | null>(null);
  const signupAttempt = useRef(0);
  const confirmationHeading = useRef<HTMLHeadingElement>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [message, setMessage] = useState('');
  const [deletedNotice, setDeletedNotice] = useState(false);
  const onDeleted = useCallback(
    async (owner: string) => {
      forgetAccountTrackedOrders(owner);
      if (await account.signOutDeletedSubject(owner)) {
        setEmail('');
        setPassword('');
        setConfirmPassword('');
        setName('');
        setPhone('');
        setMode('signin');
        setDeletedNotice(true);
      }
    },
    [account.signOutDeletedSubject],
  );
  useEffect(() => {
    if (deletedNotice && !account.verified) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [deletedNotice, account.verified]);
  useEffect(() => {
    if (account.userId) setDeletedNotice(false);
  }, [account.userId]);
  useEffect(() => {
    if (!accountDeletionEnabled || account.loading || account.verified) return;
    const attempt = readDeletionAttempt();
    if (!attempt) return;
    let active = true;
    void deletionStatus(attempt).then(async (deleted) => {
      if (deleted && active) {
        await onDeleted(attempt.subject);
        forgetDeletionAttempt(attempt.subject);
      }
    });
    return () => {
      active = false;
    };
  }, [account.loading, account.verified, onDeleted]);
  const [error, setError] = useState('');
  const subject = account.verified && account.profile ? account.userId : null;

  useEffect(() => {
    signupAttempt.current++;
    setSignupEmail(null);
  }, [account.userId, account.verified, account.recovery]);

  useEffect(() => {
    if (signupEmail) confirmationHeading.current?.focus();
  }, [signupEmail]);

  useEffect(() => {
    setName(account.profile?.name ?? '');
    setPhone(account.profile?.contactNumber ?? '');
    setEditing(false);
    setError('');
    setMessage('');
  }, [account.userId, account.profile?.name, account.profile?.contactNumber]);

  const changeMode = (next: Mode) => {
    signupAttempt.current++;
    setSignupEmail(null);
    setMode(next);
    setPassword('');
    setConfirmPassword('');
    setMessage('');
    setError('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (account.recovery) {
        if (password !== confirmPassword) throw new Error('Passwords do not match.');
        await account.updatePassword(password);
        setMessage('Your password has been updated.');
      } else if (account.verified && (!account.profile || editing)) {
        await account.saveProfile(name, phone);
        setEditing(false);
        setMessage('Your profile has been updated.');
      } else if (mode === 'signup') {
        if (password !== confirmPassword) throw new Error('Passwords do not match.');
        const submittedEmail = email.trim();
        const attempt = ++signupAttempt.current;
        const result = await account.signUp(submittedEmail, password, name, phone);
        if (result.confirmationPending && attempt === signupAttempt.current) {
          setSignupEmail(submittedEmail);
        }
      } else if (mode === 'reset') {
        await account.requestPasswordReset(email);
        setMessage('If the email belongs to an account, you will receive a password reset link.');
      } else {
        await account.signIn(email, password);
      }
      setPassword('');
      setConfirmPassword('');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const googleSignIn = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await account.signInWithGoogle();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    setSigningOut(true);
    // Clear the outgoing form before the asynchronous logout. The SDK may
    // broadcast SIGNED_OUT before server revocation completes.
    setEmail('');
    changeMode('signin');
    try {
      await account.signOut();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSigningOut(false);
      setBusy(false);
    }
  };

  const profileForm = account.verified && (!account.profile || editing);
  const passwordForm = account.recovery || (!account.verified && mode !== 'reset');
  const title = account.recovery
    ? 'Choose a new password'
    : profileForm
      ? 'Your contact details'
      : account.verified
        ? 'My account'
        : mode === 'signup'
          ? 'Create your account'
          : mode === 'reset'
            ? 'Reset your password'
            : 'Sign in';

  if (account.configured && !account.loading && window.location.pathname === '/account/confirm')
    return (
      <section className="tux-account" aria-label="Customer account">
        <div className="tux-account-heading">
          <h1>Confirm your account</h1>
          <p>Sign in to check whether your email has been verified.</p>
        </div>
        <div className="tux-account-card">
          {account.email ? (
            <>
              <p>An account is already signed in. Your current session has not been changed.</p>
              <p>To use another account, sign out from My account first.</p>
              <Link href="/account" className="tux-account-primary">
                My account
              </Link>
            </>
          ) : (
            <>
              <p>
                If you cannot sign in, check your email for the confirmation link or request a new
                account confirmation.
              </p>
              <Link href="/account" className="tux-account-primary">
                Sign in
              </Link>
            </>
          )}
          <Link href="/menu" className="tux-account-outline">
            Back to menu
          </Link>
        </div>
      </section>
    );
  if (
    signupEmail &&
    account.configured &&
    !account.loading &&
    !account.userId &&
    !account.verified &&
    !account.recovery
  )
    return (
      <section className="tux-account" aria-label="Customer account">
        <div className="tux-account-heading">
          <h1 ref={confirmationHeading} tabIndex={-1}>
            Check your email
          </h1>
          <p>Finish setting up your TUX account.</p>
        </div>
        <div className="tux-account-card">
          <p>If confirmation is needed, look for a verification email sent to:</p>
          <strong className="tux-signup-email">{signupEmail}</strong>
          <p>
            Open the verification link, then sign in. Check your spam folder if you cannot find the
            email. If you already have an account, you can sign in.
          </p>
          <button
            type="button"
            className="tux-account-primary"
            onClick={() => changeMode('signin')}
          >
            Sign in
          </button>
          <Link href="/menu" className="tux-account-outline" onClick={() => setSignupEmail(null)}>
            Back to menu
          </Link>
        </div>
      </section>
    );
  return (
    <section className="tux-account" aria-label="Customer account">
      <div className="tux-account-heading">
        {account.verified && (
          <Link href="/menu" className="tux-account-back">
            ← Back to menu
          </Link>
        )}
        <h1>{account.configured ? title : 'My account'}</h1>
        {account.configured && !account.recovery && !profileForm && !account.verified && (
          <p>
            {mode === 'reset'
              ? 'Enter your account email to receive a password reset link.'
              : 'Track your orders and manage your delivery addresses.'}
          </p>
        )}
      </div>
      {signingOut ? (
        <div role="status" className="tux-account-card">
          <p>Signing out…</p>
        </div>
      ) : account.loading ? (
        <div className="tux-account-card">
          <p role="status">Checking your account…</p>
          <Link href="/menu" className="tux-account-primary">
            Continue as guest
          </Link>
        </div>
      ) : !account.configured ? (
        <div className="tux-account-card">
          <h2>Accounts are currently unavailable</h2>
          {account.error ? (
            <p role="alert">{account.error} Refresh this page to try again.</p>
          ) : (
            <p>You can still place and track pickup orders as a guest.</p>
          )}
          <Link href="/menu" className="tux-account-primary">
            Continue as guest
          </Link>
        </div>
      ) : (
        <>
          {account.error && (
            <div role="alert" className="tux-account-card tux-account-alert">
              <p>{account.error}</p>
              <div className="tux-account-actions">
                <button type="button" onClick={account.retry}>
                  Retry
                </button>
                <button
                  type="button"
                  className="tux-account-signout"
                  onClick={() => void signOut()}
                  disabled={busy}
                >
                  Sign out
                </button>
              </div>
            </div>
          )}
          {(error || account.googleError) && (
            <p className="tux-account-alert" role="alert">
              {error || account.googleError}
            </p>
          )}
          {deletedNotice && !account.verified && (
            <p className="tux-account-notice" role="status">
              The account has been deleted successfully
            </p>
          )}
          {message && (
            <p className="tux-account-notice" role="status">
              {message}
            </p>
          )}
          {account.emailConfirmationPending && !message && (
            <p className="tux-account-notice" role="status">
              Check your email and open the confirmation link.
            </p>
          )}
          {!account.recovery &&
            !account.verified &&
            window.location.pathname === '/account/confirm' && (
              <p className="tux-account-notice">Sign in after confirming your email.</p>
            )}
          {account.recovery || profileForm || !account.verified ? (
            <>
              <form className="tux-account-card tux-account-form" onSubmit={(e) => void submit(e)}>
                {profileForm ? (
                  <>
                    {!account.profile && <p>Enter your contact details to place an order.</p>}
                    <label>
                      Your name
                      <input
                        autoComplete="name"
                        required
                        maxLength={100}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </label>
                    <label>
                      Contact number
                      <input
                        autoComplete="tel"
                        type="tel"
                        inputMode="tel"
                        required
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                      />
                    </label>
                    <p className="tux-account-caption">
                      We use this number to contact you about your order.
                    </p>
                  </>
                ) : (
                  <>
                    {!account.recovery && mode === 'signup' && (
                      <>
                        <label>
                          Your name
                          <input
                            autoComplete="name"
                            required
                            maxLength={100}
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                          />
                        </label>
                        <label>
                          Contact number
                          <input
                            autoComplete="tel"
                            type="tel"
                            inputMode="tel"
                            required
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                          />
                        </label>
                        <p className="tux-account-caption">
                          We use this number to contact you about your order.
                        </p>
                      </>
                    )}
                    {!account.recovery && (
                      <label>
                        Email
                        <input
                          autoComplete="email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </label>
                    )}
                    {passwordForm && (
                      <>
                        <PasswordField
                          key={`password-${mode}-${account.recovery}-${account.userId ?? 'guest'}`}
                          label={account.recovery ? 'New password' : 'Password'}
                          autoComplete={
                            account.recovery || mode === 'signup'
                              ? 'new-password'
                              : 'current-password'
                          }
                          required
                          minLength={account.recovery || mode === 'signup' ? 8 : undefined}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                        {!account.recovery && mode === 'signin' && (
                          <button
                            className="tux-account-forgot"
                            type="button"
                            onClick={() => changeMode('reset')}
                          >
                            Forgot password?
                          </button>
                        )}
                        {(account.recovery || mode === 'signup') && (
                          <PasswordField
                            key={`confirm-${mode}-${account.recovery}-${account.userId ?? 'guest'}`}
                            label="Confirm password"
                            autoComplete="new-password"
                            required
                            minLength={8}
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                          />
                        )}
                      </>
                    )}
                  </>
                )}
                <button type="submit" className="tux-account-primary" disabled={busy}>
                  {busy
                    ? 'Please wait…'
                    : account.recovery
                      ? 'Update password'
                      : profileForm
                        ? 'Save profile'
                        : mode === 'signup'
                          ? 'Create account'
                          : mode === 'reset'
                            ? 'Send reset link'
                            : 'Sign in'}
                </button>
                {account.googleEnabled &&
                  !account.recovery &&
                  !profileForm &&
                  !account.verified &&
                  mode !== 'reset' && (
                    <>
                      <div className="tux-google-separator">
                        <span>or</span>
                      </div>
                      <button
                        type="button"
                        className="tux-google-signin"
                        disabled={busy}
                        onClick={() => void googleSignIn()}
                      >
                        <img alt="" aria-hidden="true" src="/google-signin-g.svg" />
                        Continue with Google
                      </button>
                    </>
                  )}
                {profileForm ? (
                  <div className="tux-account-actions">
                    {account.profile && (
                      <button type="button" onClick={() => setEditing(false)}>
                        Cancel edit
                      </button>
                    )}
                    <button
                      type="button"
                      className="tux-account-signout"
                      onClick={() => void signOut()}
                      disabled={busy}
                    >
                      Sign out
                    </button>
                  </div>
                ) : (
                  !account.recovery &&
                  (mode === 'signin' ? (
                    <div className="tux-account-signup-option">
                      <p>New to TUX?</p>
                      <button
                        type="button"
                        className="tux-account-outline"
                        onClick={() => changeMode('signup')}
                      >
                        Create account
                      </button>
                    </div>
                  ) : (
                    <button
                      className="tux-account-return-link"
                      type="button"
                      onClick={() => changeMode('signin')}
                    >
                      {mode === 'reset' ? 'Back to sign in' : 'Already have an account? Sign in'}
                    </button>
                  ))
                )}
              </form>
              {!account.recovery && !profileForm && (
                <div className="tux-account-guest-option">
                  <Link href="/menu" className="tux-account-back">
                    Continue as guest
                  </Link>
                </div>
              )}
            </>
          ) : (
            account.profile && (
              <>
                <div className="tux-account-card">
                  <div className="tux-account-card-head">
                    <h2>Your contact details</h2>
                    <button type="button" onClick={() => setEditing(true)}>
                      Edit
                    </button>
                  </div>
                  <dl>
                    <div>
                      <dt>Name</dt>
                      <dd>{account.profile.name}</dd>
                    </div>
                    <div>
                      <dt>Email</dt>
                      <dd>{account.email}</dd>
                    </div>
                    <div>
                      <dt>Contact number</dt>
                      <dd>{account.profile.contactNumber}</dd>
                    </div>
                  </dl>
                </div>
                <div className="tux-account-card">
                  <h2>Order history</h2>
                  <p className="tux-account-caption">Track your orders and view receipts.</p>
                  <Link href="/account/orders" className="tux-account-outline">
                    View order history
                  </Link>
                </div>
                {subject && (
                  <>
                    <SavedAddresses key={subject} subject={subject} />
                    <ChangePasswordCard key={subject} />
                  </>
                )}
                <section className="tux-account-session-actions" aria-label="Account actions">
                  <button
                    type="button"
                    className="tux-account-signout"
                    onClick={() => void signOut()}
                    disabled={busy}
                  >
                    Sign out
                  </button>
                  {subject && accountDeletionEnabled && (
                    <DeleteAccountCard
                      key={subject + '-delete'}
                      subject={subject}
                      onDeleted={onDeleted}
                    />
                  )}
                </section>
              </>
            )
          )}
        </>
      )}
    </section>
  );
}
