import { useState, type FormEvent } from 'react';
import { useCustomerAccount } from './CustomerAccount';
export function ChangePasswordCard() {
  const account = useCustomerAccount();
  const [open, setOpen] = useState(false),
    [current, setCurrent] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const close = () => {
    setOpen(false);
    setCurrent('');
    setPassword('');
    setConfirm('');
    setError('');
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setNotice('');
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await account.changePassword(current, password);
      close();
      setNotice('Your password has been updated.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update your password.');
    } finally {
      setBusy(false);
    }
  };
  const resetGooglePassword = async () => {
    if (busy || !account.email) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await account.requestPasswordReset(account.email);
      setNotice('If your account can receive email, you will receive a password reset link.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not request a password reset.');
    } finally {
      setBusy(false);
    }
  };
  if (account.googleOnly)
    return (
      <section className="tux-account-card">
        <div className="tux-account-card-head">
          <h2>Password</h2>
          <button type="button" disabled={busy} onClick={() => void resetGooglePassword()}>
            Set or reset password
          </button>
        </div>
        <p>You can sign in with Google without a password.</p>
        {notice && (
          <>
            <p role="status">{notice}</p>
            <p>Sign out before opening the reset link.</p>
          </>
        )}
        {error && (
          <p role="alert" className="tux-account-alert">
            {error}
          </p>
        )}
      </section>
    );
  return (
    <section className="tux-account-card">
      <div className="tux-account-card-head">
        <h2>Password</h2>
        {!open && (
          <button
            type="button"
            onClick={() => {
              setNotice('');
              setOpen(true);
            }}
          >
            Change password
          </button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {open && (
        <form className="tux-account-form tux-saved-address-form" onSubmit={(e) => void save(e)}>
          <label>
            Current password
            <input
              type="password"
              autoComplete="current-password"
              required
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="tux-account-alert">
              {error}
            </p>
          )}
          <button className="tux-account-primary" disabled={busy}>
            Update password
          </button>
          <button type="button" className="tux-account-outline" disabled={busy} onClick={close}>
            Cancel
          </button>
        </form>
      )}
    </section>
  );
}
