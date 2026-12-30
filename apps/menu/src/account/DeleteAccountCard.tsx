import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PasswordField } from './PasswordField';
import { useCustomerAccount } from './CustomerAccount';
import {
  completeAccountDeletion,
  confirmPasswordDeletion,
  deletionStatus,
  forgetDeletionAttempt,
  getDeletionAttempt,
  prepareAccountDeletion,
  readDeletionAttempt,
} from './accountDeletion';
export function DeleteAccountCard({
  subject,
  onDeleted,
}: {
  subject: string;
  onDeleted: (subject: string) => Promise<void>;
}) {
  const account = useCustomerAccount();
  const returned = readDeletionAttempt();
  const [open, setOpen] = useState(
    Boolean(
      returned?.subject === subject &&
      returned.mode === 'google' &&
      Date.now() - returned.createdAt < 10 * 60 * 1000 &&
      window.location.pathname === '/account/google' &&
      !account.googleError,
    ),
  );
  const [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const googleReturned = Boolean(
    returned?.subject === subject &&
    returned.mode === 'google' &&
    Date.now() - returned.createdAt < 10 * 60 * 1000 &&
    window.location.pathname === '/account/google' &&
    !account.googleError,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusOnOpen = useRef(false);
  const focusOnClose = useRef(false);
  useEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      headingRef.current?.focus();
    } else if (!open && focusOnClose.current) {
      focusOnClose.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);
  const cancel = () => {
    focusOnClose.current = true;
    forgetDeletionAttempt(subject);
    setOpen(false);
    setError('');
    setPassword('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const attempt = getDeletionAttempt(subject, account.googleOnly ? 'google' : 'password');
      if (await deletionStatus(attempt)) {
        await onDeleted(subject);
        forgetDeletionAttempt(subject);
        return;
      }
      if (account.googleOnly) {
        if (googleReturned) {
          await completeAccountDeletion(attempt, await account.getVerifiedAccessToken(subject));
        } else {
          await prepareAccountDeletion(attempt, await account.getVerifiedAccessToken(subject));
          await account.beginGoogleDeletion(subject);
          return;
        }
      } else {
        if (!account.email) throw new Error('Could not verify your account.');
        await confirmPasswordDeletion(
          attempt,
          account.email,
          password,
          account.getVerifiedAccessToken,
        );
      }
      await onDeleted(subject);
      forgetDeletionAttempt(subject);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not confirm account deletion. Please retry.',
      );
    } finally {
      setPassword('');
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button
        ref={triggerRef}
        type="button"
        className="tux-delete-link"
        aria-expanded={false}
        onClick={() => {
          focusOnOpen.current = true;
          setOpen(true);
        }}
      >
        Delete account
      </button>
    );
  return (
    <section
      className="tux-account-card tux-delete-account"
      aria-label="Delete account confirmation"
    >
      <form className="tux-account-form" onSubmit={(e) => void submit(e)}>
        <h2 ref={headingRef} tabIndex={-1}>
          Do you want to delete your account?
        </h2>
        <p>
          Your sign-in, contact profile and saved addresses will be deleted. You will lose access to
          your account order history and receipts.
        </p>
        {!account.googleOnly && (
          <PasswordField
            label="Current password"
            autoComplete="current-password"
            required
            value={password}
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
        {account.googleOnly && !googleReturned && (
          <p>Verify your identity by signing in with Google again.</p>
        )}
        {error && (
          <p role="alert" className="tux-account-alert">
            {error}
          </p>
        )}
        <button className="tux-delete-confirm" type="submit" disabled={busy}>
          {busy
            ? 'Please wait…'
            : account.googleOnly && !googleReturned
              ? 'Verify with Google'
              : 'Delete my account'}
        </button>
        <button type="button" className="tux-account-outline" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </form>
    </section>
  );
}
