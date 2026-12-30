import { accountConfiguration } from './accountContract';
import { awaitWithAbort } from '../lib/await-with-abort';
import { loadPendingCheckoutAttempt, withCheckoutLock } from '../lib/checkout-attempt';
const config = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});
export const accountDeletionEnabled = Boolean(
  config && import.meta.env.VITE_MENU_CUSTOMER_DELETE_ENABLED === 'true',
);
const key = 'tux-menu-customer-deletion-v1';
type Attempt = { subject: string; proof: string; mode: 'password' | 'google'; createdAt: number };
export function readDeletionAttempt(): Attempt | null {
  try {
    const x = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      !x ||
      typeof x.subject !== 'string' ||
      typeof x.proof !== 'string' ||
      !/^[a-f0-9]{64}$/.test(x.proof) ||
      !['password', 'google'].includes(x.mode) ||
      !Number.isFinite(x.createdAt) ||
      Date.now() - x.createdAt < 0 ||
      Date.now() - x.createdAt > 24 * 60 * 60 * 1000
    )
      return null;
    return x as Attempt;
  } catch {
    return null;
  }
}
export function forgetDeletionAttempt(subject: string) {
  try {
    if (readDeletionAttempt()?.subject === subject) sessionStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}
export function getDeletionAttempt(subject: string, mode: Attempt['mode']): Attempt {
  const old = readDeletionAttempt();
  if (
    old &&
    old.subject === subject &&
    old.mode === mode &&
    Date.now() - old.createdAt < 10 * 60 * 1000
  )
    return old;
  const attempt = {
    subject,
    proof: Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join(''),
    mode,
    createdAt: Date.now(),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(attempt));
    if (readDeletionAttempt()?.proof !== attempt.proof) throw Error();
  } catch {
    throw new Error('Could not securely confirm deletion. Try another browser.');
  }
  return attempt;
}
type Result =
  | 'PREPARED'
  | 'DELETED'
  | 'UNKNOWN'
  | 'ORDER_IN_PROGRESS'
  | 'RATE_LIMITED'
  | 'FORBIDDEN'
  | 'AUTH_REQUIRED'
  | 'FRESH_AUTH_REQUIRED'
  | 'UNAVAILABLE';
async function request(
  action: 'prepare' | 'complete' | 'status',
  attempt: Attempt,
  token?: string,
): Promise<Result> {
  if (!accountDeletionEnabled || !config)
    throw new Error('Account deletion is currently unavailable. Try again later.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(config.url + '/functions/v1/customer-account-delete', {
      method: 'POST',
      headers: {
        apikey: config.key,
        'content-type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({ action, proof: attempt.proof }),
      cache: 'no-store',
      signal: controller.signal,
    });
    const raw: unknown = await response.json();
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'status' in raw &&
      typeof raw.status === 'string' &&
      [
        'PREPARED',
        'DELETED',
        'UNKNOWN',
        'ORDER_IN_PROGRESS',
        'RATE_LIMITED',
        'FORBIDDEN',
        'AUTH_REQUIRED',
        'FRESH_AUTH_REQUIRED',
        'UNAVAILABLE',
      ].includes(raw.status)
    )
      return raw.status as Result;
    throw Error();
  } finally {
    clearTimeout(timeout);
  }
}
export async function deletionStatus(attempt: Attempt) {
  try {
    return (await request('status', attempt)) === 'DELETED';
  } catch {
    return false;
  }
}
const failure = (result: Result) =>
  new Error(
    result === 'ORDER_IN_PROGRESS'
      ? 'An order is still in progress, or the restaurant has not closed that business day. Try again once both are complete.'
      : result === 'RATE_LIMITED'
        ? 'Too many attempts. Please try again in a few minutes.'
        : result === 'AUTH_REQUIRED' || result === 'FORBIDDEN' || result === 'FRESH_AUTH_REQUIRED'
          ? 'Could not confirm your identity. Please sign in again and retry.'
          : 'Could not confirm account deletion. Please retry.',
  );
export async function prepareAccountDeletion(attempt: Attempt, token: string) {
  const result = await request('prepare', attempt, token);
  if (result !== 'PREPARED') throw failure(result);
}
export async function completeAccountDeletion(attempt: Attempt, token: string) {
  // Keep exact checkout retries intact and serialize with any same-browser checkout.
  try {
    return await withCheckoutLock(async () => {
      const pending = loadPendingCheckoutAttempt();
      if (
        pending &&
        (pending.identityBindingInvalid || pending.customerAuthUserId === attempt.subject)
      )
        throw new Error('Please resolve your previous order attempt before deleting your account.');
      let result: Result;
      try {
        result = await request('complete', attempt, token);
      } catch {
        if (await deletionStatus(attempt)) return;
        throw failure('UNAVAILABLE');
      }
      if (result === 'DELETED') return;
      if (result === 'UNAVAILABLE' || result === 'AUTH_REQUIRED' || result === 'FORBIDDEN') {
        if (await deletionStatus(attempt)) return;
      }
      throw failure(result);
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'checkout_journal_invalid')
      throw new Error('Please resolve your previous order attempt before deleting your account.', {
        cause: error,
      });
    if (error instanceof Error && error.message.startsWith('checkout_lock_'))
      throw new Error('An order may still be submitting. Please wait and try again.', {
        cause: error,
      });
    throw error;
  }
}
export async function confirmPasswordDeletion(
  attempt: Attempt,
  email: string,
  password: string,
  verify: (subject: string) => Promise<string>,
) {
  if (!config || !password) throw new Error('Enter your current password.');
  await prepareAccountDeletion(attempt, await verify(attempt.subject));
  const { createClient } = await import('@supabase/supabase-js');
  const isolated = createClient(config.url, config.key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'tux-menu-delete-fresh-auth-v1',
    },
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let successful = false;
  try {
    const auth = await awaitWithAbort(
      isolated.auth.signInWithPassword({ email, password }),
      controller.signal,
    );
    if (auth.error || auth.data.user?.id !== attempt.subject || !auth.data.session)
      throw new Error('Could not verify your password. Please try again.');
    await verify(attempt.subject);
    await completeAccountDeletion(attempt, auth.data.session.access_token);
    successful = true;
  } finally {
    clearTimeout(timeout);
    if (!successful) void isolated.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}
