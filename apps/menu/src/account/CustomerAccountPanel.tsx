import { CustomerReceiptButton } from './CustomerReceiptButton';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { useCustomerAccount } from './CustomerAccount';
import type { HistoryPage, HistoryStatus } from './accountContract';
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
const statusLabels: Record<HistoryStatus, string> = {
  SUBMITTED: 'Submitted',
  PREPARING: 'Approved · Preparing',
  READY_FOR_PICKUP: 'Ready for pickup',
  COLLECTED: 'Collected',
  OUT_FOR_DELIVERY: 'In delivery',
  DELIVERED: 'Delivered',
  RETURNED: 'Returned',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};
const formatDate = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(date));
const money = (minor: number) =>
  new Intl.NumberFormat('en-EG', {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 2,
  }).format(minor / 100);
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
  const [history, setHistory] = useState<{ subject: string; page: HistoryPage } | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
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

  useEffect(() => {
    if (!subject) {
      setHistory(null);
      setHistoryError('');
      setHistoryBusy(false);
      return;
    }
    let active = true;
    setHistory(null);
    setHistoryBusy(true);
    setHistoryError('');
    void account
      .getHistory(subject)
      .then((page) => {
        if (active) setHistory({ subject, page });
      })
      .catch(() => {
        if (active) setHistoryError('Could not load your order history. Please retry.');
      })
      .finally(() => {
        if (active) setHistoryBusy(false);
      });
    return () => {
      active = false;
    };
  }, [subject, account.getHistory, historyRevision]);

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
        setMessage('Your profile is saved.');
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
        setMessage(
          'If the email belongs to an account, you will receive a reset link. Follow the secure link in your email.',
        );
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

  const loadMore = async () => {
    const cursor = history?.subject === subject ? history.page.nextCursor : null;
    if (!cursor || !subject || historyBusy) return;
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const page = await account.getHistory(subject, cursor);
      setHistory((previous) =>
        previous?.subject === subject
          ? {
              subject,
              page: {
                orders: [...previous.page.orders, ...page.orders],
                nextCursor: page.nextCursor,
              },
            }
          : previous,
      );
    } catch {
      setHistoryError('Could not load more orders. Please retry.');
    } finally {
      setHistoryBusy(false);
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
  const visibleHistory = history?.subject === subject ? history.page : null;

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
              <p>To use another account, sign out from My Account first.</p>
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
          <p>If confirmation is needed, check your inbox for a verification link at:</p>
          <strong className="tux-signup-email">{signupEmail}</strong>
          <p>
            Open the link to confirm your email, then sign in. Check your spam folder if needed. If
            you already have an account, you can sign in.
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
            <p>You can still order and track your pickup as a guest. No account is required.</p>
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
                <button type="button" onClick={() => void signOut()} disabled={busy}>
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
              Your account has been successfully deleted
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
            <form className="tux-account-card tux-account-form" onSubmit={(e) => void submit(e)}>
              {profileForm ? (
                <>
                  {!account.profile && (
                    <p>Complete your contact details before placing an order.</p>
                  )}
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
                  <p className="tux-account-caption">So TUX can contact you about your order.</p>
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
                        So TUX can contact you about your order.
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
                  <button type="button" onClick={() => void signOut()} disabled={busy}>
                    Sign out
                  </button>
                </div>
              ) : (
                !account.recovery && (
                  <div className="tux-account-actions">
                    {mode !== 'signin' && (
                      <button type="button" onClick={() => changeMode('signin')}>
                        {mode === 'reset' ? 'Back to sign in' : 'Already have an account? Sign in'}
                      </button>
                    )}
                    {mode === 'signin' && (
                      <button type="button" onClick={() => changeMode('signup')}>
                        Create account
                      </button>
                    )}
                    {mode === 'signin' && (
                      <button type="button" onClick={() => changeMode('reset')}>
                        Forgot password?
                      </button>
                    )}
                    <Link href="/menu" className="tux-account-back">
                      Continue as guest
                    </Link>
                  </div>
                )
              )}
            </form>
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
                  <button
                    type="button"
                    className="tux-account-outline"
                    onClick={() => void signOut()}
                    disabled={busy}
                  >
                    Sign out
                  </button>
                </div>
                <div className="tux-account-card">
                  <div className="tux-account-card-head">
                    <h2>Order history</h2>
                    <button
                      type="button"
                      disabled={historyBusy}
                      onClick={() => setHistoryRevision((value) => value + 1)}
                    >
                      Refresh
                    </button>
                  </div>
                  <p className="tux-account-caption">Orders placed through your account.</p>
                  {historyError && (
                    <p role="alert" className="tux-account-alert">
                      {historyError}
                    </p>
                  )}
                  {historyBusy && !visibleHistory ? (
                    <p role="status">Loading orders…</p>
                  ) : visibleHistory?.orders.length === 0 ? (
                    <p>No account orders yet.</p>
                  ) : (
                    visibleHistory?.orders.map((order, index) => (
                      <article
                        key={order.orderNumber + order.createdAt + index}
                        className="tux-account-order"
                      >
                        <div className="tux-account-card-head">
                          <h3>{order.orderNumber}</h3>
                          <span
                            className={
                              'tux-account-status tux-account-status-' + order.status.toLowerCase()
                            }
                          >
                            {order.status === 'PREPARING' &&
                            order.fulfillmentPreference === 'DELIVERY'
                              ? 'Approved'
                              : statusLabels[order.status]}
                          </span>
                        </div>
                        <p className="tux-account-caption">{formatDate(order.createdAt)}</p>
                        {order.status === 'REJECTED' && order.rejectionReason && (
                          <p className="tux-account-caption">{order.rejectionReason}</p>
                        )}
                        <ul>
                          {order.items.map((item, itemIndex) => (
                            <li key={item.productName + itemIndex}>
                              {item.quantity} × {item.productName}
                              {item.removedIngredients?.map((entry) => (
                                <div className="ingredient-without" key={entry.label}>
                                  Without {entry.label}
                                </div>
                              ))}
                            </li>
                          ))}
                        </ul>
                        <p>
                          Estimated items total:{' '}
                          <strong>{money(order.estimatedItemsSubtotalMinor)}</strong>
                        </p>
                        <div className="tux-account-actions">
                          <Link
                            className="tux-account-outline"
                            href={'/track-order?order=' + encodeURIComponent(order.orderNumber)}
                          >
                            Track order
                          </Link>
                          <CustomerReceiptButton
                            orderNumber={order.orderNumber}
                            status={order.status}
                          />
                        </div>
                      </article>
                    ))
                  )}
                  {visibleHistory?.nextCursor && (
                    <button
                      className="tux-account-outline"
                      type="button"
                      disabled={historyBusy}
                      onClick={() => void loadMore()}
                    >
                      {historyBusy ? 'Loading…' : 'Load more orders'}
                    </button>
                  )}
                  {visibleHistory?.orders.length === 0 && (
                    <Link href="/menu" className="tux-account-primary">
                      Explore our menu
                    </Link>
                  )}
                </div>
                {subject && (
                  <>
                    <SavedAddresses key={subject} subject={subject} />
                    <ChangePasswordCard key={subject} />
                    {accountDeletionEnabled && (
                      <DeleteAccountCard
                        key={subject + '-delete'}
                        subject={subject}
                        onDeleted={onDeleted}
                      />
                    )}
                  </>
                )}
              </>
            )
          )}
        </>
      )}
    </section>
  );
}
