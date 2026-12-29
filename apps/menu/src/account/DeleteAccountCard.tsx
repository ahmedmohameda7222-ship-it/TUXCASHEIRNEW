import { useState, type FormEvent } from 'react';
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
  const cancel = () => {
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
  return (
    <section className="tux-account-card tux-delete-account">
      <div className="tux-account-card-head">
        <h2>Delete account</h2>
        {!open && (
          <button type="button" className="tux-delete-link" onClick={() => setOpen(true)}>
            Delete account
          </button>
        )}
      </div>
      {!open ? (
        <p className="tux-account-caption">Permanently remove your customer account.</p>
      ) : (
        <form className="tux-account-form" onSubmit={(e) => void submit(e)}>
          <h3>Do you want to delete your account?</h3>
          <p>
            Your sign-in, contact profile and saved addresses will be deleted. You will lose access
            to your account order history and receipts.
          </p>
          <p className="tux-account-caption">
            We keep required financial, order and receipt records, including some original order
            details. You can delete your account after any current order is finished and its
            business day has closed.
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
      )}
    </section>
  );
}
