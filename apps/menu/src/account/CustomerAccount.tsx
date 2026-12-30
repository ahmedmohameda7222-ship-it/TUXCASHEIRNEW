import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { accountDeadline, accountFetch } from './accountDeadline';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { assertDurableNewAddressDraft, clearOwnerAddressDrafts } from './addressDraft';
import {
  accountConfiguration,
  googleRedirect,
  parseHistory,
  parseProfile,
  validatedProfile,
  type AccountProfile,
  type HistoryCursor,
  type HistoryPage,
} from './accountContract';

import {
  AddressConflictError,
  AddressSaveUncertainError,
  parseSavedAddress,
  validateSavedAddress,
  type SavedAddress,
  type SavedAddressDraft,
} from './savedAddressContract';

type Identity = { token: string; user: User; verified: boolean; profile: AccountProfile | null };
// Recovery authority is ephemeral and scoped to the precise authenticated session.
// A different login for the same subject is not a continuation of recovery.
type RecoveryAuthority = { userId: string; accessToken: string; refreshToken: string };
function matchesRecovery(authority: RecoveryAuthority, session: Session | null | undefined) {
  return Boolean(
    session &&
    session.user.id === authority.userId &&
    session.access_token === authority.accessToken &&
    session.refresh_token === authority.refreshToken,
  );
}
type AccountState = {
  configured: boolean;
  googleEnabled: boolean;
  googleError: string | null;
  googleOnly: boolean;
  signInWithGoogle(): Promise<void>;
  beginGoogleDeletion(expectedUserId: string): Promise<void>;
  signOutDeletedSubject(expectedUserId: string): Promise<boolean>;
  loading: boolean;
  verified: boolean;
  userId: string | null;
  email: string | null;
  profile: AccountProfile | null;
  error: string | null;
  recovery: boolean;
  emailConfirmationPending: boolean;
  signIn(email: string, password: string): Promise<void>;
  signUp(
    email: string,
    password: string,
    name: string,
    contactNumber: string,
  ): Promise<{ confirmationPending: boolean }>;
  changePassword(currentPassword: string, password: string): Promise<void>;
  getSavedAddresses(expectedUserId: string): Promise<SavedAddress[]>;
  saveAddress(
    expectedUserId: string,
    id: string,
    expectedRevision: number,
    draft: SavedAddressDraft,
    reconcile?: boolean,
  ): Promise<SavedAddress>;
  removeAddress(expectedUserId: string, id: string, revision: number): Promise<void>;
  signOut(): Promise<void>;
  saveProfile(name: string, contactNumber: string): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  updatePassword(password: string): Promise<void>;
  getVerifiedAccessToken(expectedUserId: string): Promise<string>;
  getHistory(expectedUserId: string, cursor?: HistoryCursor): Promise<HistoryPage>;
  retry(): void;
};

const notAvailable = async (): Promise<never> => {
  throw new Error('Customer accounts are currently unavailable. You can still order as a guest.');
};
const disabled: AccountState = {
  configured: false,
  googleEnabled: false,
  googleError: null,
  googleOnly: false,
  signInWithGoogle: notAvailable,
  beginGoogleDeletion: notAvailable,
  signOutDeletedSubject: notAvailable,
  loading: false,
  verified: false,
  userId: null,
  email: null,
  profile: null,
  error: null,
  recovery: false,
  emailConfirmationPending: false,
  signIn: notAvailable,
  signUp: notAvailable,
  changePassword: notAvailable,
  getSavedAddresses: notAvailable,
  saveAddress: notAvailable,
  removeAddress: notAvailable,
  signOut: notAvailable,
  saveProfile: notAvailable,
  requestPasswordReset: notAvailable,
  updatePassword: notAvailable,
  getVerifiedAccessToken: notAvailable,
  getHistory: notAvailable,
  retry: () => undefined,
};
const Context = createContext<AccountState>(disabled);
const profileColumns = 'user_id,name,contact_number';
const ADDRESS_REQUEST_TIMEOUT_MS = 15_000;
class AddressRequestDeadlineError extends Error {
  constructor(readonly mutationSent: boolean) {
    super('Address request timed out. Please retry.');
    this.name = 'AddressRequestDeadlineError';
  }
}

const trustedConfig = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});

const legacyConfirmationPath = '/account/confirm';
// Legacy provider redirects may contain a PKCE code after email confirmation.
// Do not let that code replace an unrelated signed-in customer's main session;
// sign in normally to check confirmation. Modern token-hash actions verify in isolation.
if (
  typeof window !== 'undefined' &&
  window.location.pathname === legacyConfirmationPath &&
  (window.location.search || window.location.hash)
)
  window.history.replaceState(window.history.state, '', legacyConfirmationPath);

const googleCallbackPath = '/account/google';
const googleIntentKey = 'tux-menu-google-intent-v1';
const googleErrorMessage = 'Could not sign in with Google. Try again or use your email.';
const googleCallback =
  typeof window !== 'undefined' && window.location.pathname === googleCallbackPath;
const googleReturnTo =
  typeof window !== 'undefined' && trustedConfig
    ? googleRedirect(
        {
          enabled: import.meta.env.VITE_MENU_GOOGLE_AUTH_ENABLED,
          origin: import.meta.env.VITE_MENU_GOOGLE_AUTH_ORIGIN,
        },
        window.location.origin,
      )
    : null;
// Distinguish this tab's explicit Google attempt from an unrelated email/recovery PKCE verifier.
// This marker is not an identity credential; the SDK and Auth server still validate PKCE/state.
function hasGoogleIntent() {
  try {
    const value = Number(window.sessionStorage.getItem(googleIntentKey));
    const age = Date.now() - value;
    return value > 0 && age >= 0 && age <= 15 * 60 * 1000;
  } catch {
    return false;
  }
}
const googleCallbackAllowed = Boolean(googleReturnTo && googleCallback && hasGoogleIntent());
function scrubGoogleCallback() {
  if (window.location.pathname === googleCallbackPath) {
    window.history.replaceState(window.history.state, '', googleCallbackPath);
    try {
      window.sessionStorage.removeItem(googleIntentKey);
    } catch {
      /* blocked storage */
    }
  }
}

let singletonPromise: Promise<SupabaseClient> | null = null;
async function getClient(): Promise<SupabaseClient | null> {
  const config = trustedConfig;
  if (!config || typeof window === 'undefined') return null;
  // The account SDK is lazy: guest customers never download it when auth is off.
  singletonPromise ??= import('@supabase/supabase-js')
    .then(({ createClient }) =>
      createClient(config.url, config.key, {
        global: { fetch: accountFetch },
        auth: {
          flowType: 'pkce',
          detectSessionInUrl:
            window.location.pathname !== '/account/email-action' &&
            window.location.pathname !== legacyConfirmationPath &&
            (!googleCallback || googleCallbackAllowed),
          persistSession: true,
          autoRefreshToken: true,
          storageKey: 'tux-menu-customer-auth-v1',
        },
      }),
    )
    .catch((error) => {
      singletonPromise = null;
      throw error;
    });
  return accountDeadline(singletonPromise);
}

/** Email-link actions deliberately use an isolated session. Inspect the main
 * browser session immediately before verification/reset, never mutate it. */
export async function assertCustomerSessionAbsent(): Promise<void> {
  const localClient = await getClient();
  if (!localClient) throw new Error('customer_auth_unavailable');
  const result = await accountDeadline(localClient.auth.getSession());
  if (result.error || result.data.session) throw new Error('customer_session_present');
}

// Preserve the existing customer-facing errors while distinguishing an
// authoritative loss of account access from an ordinary transport failure.
class AccountAuthorityDeniedError extends Error {}

async function verifiedUser(client: SupabaseClient, expected: Session): Promise<User> {
  const { data, error } = await accountDeadline(client.auth.getUser(expected.access_token));
  const user = data.user;
  if (error) {
    if (error.status === 401 || error.status === 403)
      throw new AccountAuthorityDeniedError('Your session expired. Sign in again.');
    throw new Error('Your session expired. Sign in again.');
  }
  if (!user || user.id !== expected.user.id)
    throw new AccountAuthorityDeniedError('Your session expired. Sign in again.');
  return user;
}
const isVerified = (user: User) => Boolean(user.email && user.email_confirmed_at);
async function assertExpectedSession(client: SupabaseClient, expected: Session): Promise<void> {
  const latest = await accountDeadline(client.auth.getSession());
  if (
    latest.error ||
    latest.data.session?.user.id !== expected.user.id ||
    latest.data.session.access_token !== expected.access_token ||
    latest.data.session.refresh_token !== expected.refresh_token
  ) {
    throw new AccountAuthorityDeniedError('The selected account changed. Please sign in again.');
  }
}
async function readProfile(
  client: SupabaseClient,
  expected: Session,
): Promise<AccountProfile | null> {
  const config = trustedConfig;
  if (!config) throw new Error('Customer accounts are currently unavailable.');
  await assertExpectedSession(client, expected);
  const url = new URL(config.url + '/rest/v1/menu_customer_profiles');
  url.searchParams.set('select', profileColumns);
  url.searchParams.set('user_id', 'eq.' + expected.user.id);
  // Pin the read to the exact verified bearer; the mutable SDK session may
  // have been revoked or replaced while getUser was in flight.
  const response = await accountFetch(url, {
    headers: { apikey: config.key, Authorization: 'Bearer ' + expected.access_token },
    cache: 'no-store',
  });
  if (response.status === 401 || response.status === 403)
    throw new AccountAuthorityDeniedError('Could not load your profile. Please retry.');
  if (!response.ok) throw new Error('Could not load your profile. Please retry.');
  const rows: unknown = await accountDeadline(response.json());
  await assertExpectedSession(client, expected);
  if (!Array.isArray(rows) || rows.length > 1)
    throw new Error('Could not load your profile. Please retry.');
  try {
    return parseProfile(rows[0] ?? null, expected.user.id);
  } catch (cause) {
    throw new AccountAuthorityDeniedError('Could not load your profile. Please retry.', { cause });
  }
}

function redirectTo(path: '/account/confirm' | '/account/reset') {
  return new URL(path, window.location.origin).toString();
}
function requirePassword(password: string) {
  if (password.length < 8) throw new Error('Choose a password with at least 8 characters.');
}

export function CustomerAccountProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null | undefined>(
    trustedConfig ? undefined : null,
  );
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(Boolean(trustedConfig));
  const [error, setError] = useState<string | null>(null);
  const [recoveryAuthority, setRecoveryAuthority] = useState<RecoveryAuthority | null>(null);
  const recoveryRef = useRef<RecoveryAuthority | null>(null);
  const clearRecovery = useCallback(() => {
    recoveryRef.current = null;
    setRecoveryAuthority(null);
  }, []);
  const recovery = Boolean(recoveryAuthority && matchesRecovery(recoveryAuthority, session));
  const [emailConfirmationPending, setEmailConfirmationPending] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!trustedConfig) {
      if (googleCallback) scrubGoogleCallback();
      return;
    }
    let active = true;
    void getClient()
      .then(async (value) => {
        if (googleCallback && value) {
          const initial = new URL(window.location.href);
          const hadPayload = Boolean(initial.search || initial.hash);
          const result = await accountDeadline(value.auth.initialize());
          // Successful PKCE exchange removes the code. A missing verifier, an
          // OAuth error, an implicit token or an unrelated payload cannot be considered success.
          const leftover = Boolean(window.location.search || window.location.hash);
          if (hadPayload && (!googleCallbackAllowed || result.error || leftover) && active)
            setGoogleError(googleErrorMessage);
          scrubGoogleCallback();
        }
        if (active) setClient(value);
      })
      .catch(() => {
        if (googleCallback) scrubGoogleCallback();
        if (active) {
          setSession(null);
          setChecking(false);
          setError('Could not load your account. You can still order as a guest.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!client) return;
    let active = true;
    let observed = false;
    let lastDraftOwner: string | null = null;
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      observed = true;
      if (lastDraftOwner && next?.user.id !== lastDraftOwner)
        clearOwnerAddressDrafts(lastDraftOwner);
      lastDraftOwner = next?.user.id ?? null;
      if (event === 'PASSWORD_RECOVERY' && next) {
        if (!recoveryRef.current || !matchesRecovery(recoveryRef.current, next)) {
          const authority = {
            userId: next.user.id,
            accessToken: next.access_token,
            refreshToken: next.refresh_token,
          };
          recoveryRef.current = authority;
          setRecoveryAuthority(authority);
        }
      } else if (recoveryRef.current && !matchesRecovery(recoveryRef.current, next)) {
        clearRecovery();
      }
      if (!next) {
        setIdentity(null);
        setError(null);
        setChecking(false);
        clearRecovery();
      }
      setSession(next);
    });
    // INITIAL_SESSION is delivered by the SDK, including PKCE callback
    // resolution. A failed initialization must not leave the UI spinning.
    void accountDeadline(client.auth.getSession())
      .then(({ error: sessionError }) => {
        if (sessionError) throw sessionError;
      })
      .catch(() => {
        if (active && !observed) {
          setSession(null);
          setChecking(false);
          setError('Could not restore your session. Please sign in again.');
        }
      });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client, clearRecovery]);

  useEffect(() => {
    if (!client || !session) return;
    let active = true;
    setChecking(true);
    setError(null);
    const expected = session;
    void (async () => {
      try {
        const user = await verifiedUser(client, expected);
        if (!active) return;
        await assertExpectedSession(client, expected);
        if (!active) return;
        const verified = isVerified(user);
        let profile = verified ? await readProfile(client, expected) : null;
        if (!active) return;
        if (
          verified &&
          !profile &&
          user.app_metadata?.provider === 'email' &&
          !googleCallback &&
          trustedConfig &&
          typeof user.user_metadata?.tux_name === 'string' &&
          typeof user.user_metadata?.tux_contact_number === 'string'
        ) {
          // Editable signup metadata is only an optional prefill, never identity or authorization.
          // Invalid metadata from a legacy or malicious account must not block profile completion.
          let initial: AccountProfile | null = null;
          try {
            initial = validatedProfile(
              user.user_metadata.tux_name,
              user.user_metadata.tux_contact_number,
            );
          } catch {
            /* fall back to manual profile */
          }
          if (initial) {
            await assertExpectedSession(client, expected);
            if (!active) return;
            const response = await accountFetch(
              trustedConfig.url + '/rest/v1/menu_customer_profiles?select=' + profileColumns,
              {
                method: 'POST',
                headers: {
                  apikey: trustedConfig.key,
                  Authorization: 'Bearer ' + expected.access_token,
                  'Content-Type': 'application/json',
                  Prefer: 'return=representation',
                },
                cache: 'no-store',
                body: JSON.stringify({ name: initial.name, contact_number: initial.contactNumber }),
              },
            );
            if (!active) return;
            await assertExpectedSession(client, expected);
            if (!active) return;
            if (response.status === 409) profile = await readProfile(client, expected);
            else if (response.ok) {
              const rows: unknown = await accountDeadline(response.json());
              if (Array.isArray(rows) && rows.length === 1)
                profile = parseProfile(rows[0], user.id);
            }
          }
        }
        if (active) {
          setIdentity({ token: expected.access_token, user, verified, profile });
          if (verified) setEmailConfirmationPending(false);
        }
      } catch {
        if (active) {
          setIdentity(null);
          setError('Could not verify your account. Please retry or sign in again.');
        }
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [client, session, revision]);

  // A stale previous subject/token is never exposed while verification or
  // refresh is in flight, even if an old network response arrives late.
  const current = session && identity?.token === session.access_token ? identity : null;
  const approved = Boolean(current?.verified && !recovery);
  const loading = session === undefined || checking || Boolean(session && !current && !error);
  const requireClient = useCallback(() => {
    if (!client) throw new Error('Customer accounts are currently unavailable.');
    return client;
  }, [client]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const auth = requireClient().auth;
      setError(null);
      setGoogleError(null);
      const result = await accountDeadline(
        auth.signInWithPassword({ email: email.trim(), password }),
      );
      if (result.error) {
        // Do not distinguish a non-existent account from a rejected credential.
        throw new Error(
          'Could not sign in. Check your email and password, and make sure your email is verified.',
        );
      }
      clearRecovery();
      setEmailConfirmationPending(false);
      setSession(result.data.session);
    },
    [requireClient, clearRecovery],
  );

  const signInWithGoogle = useCallback(async () => {
    if (!googleReturnTo || recoveryRef.current || session) throw new Error(googleErrorMessage);
    setGoogleError(null);
    setError(null);
    try {
      const auth = requireClient().auth;
      const latest = await accountDeadline(auth.getSession());
      if (latest.error || latest.data.session) throw new Error(googleErrorMessage);
      window.sessionStorage.setItem(googleIntentKey, String(Date.now()));
      const { error } = await accountDeadline(
        auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: googleReturnTo,
            scopes: 'openid email profile',
            queryParams: { prompt: 'select_account' },
          },
        }),
      );
      if (error) throw error;
    } catch {
      try {
        window.sessionStorage.removeItem(googleIntentKey);
      } catch {
        /* blocked storage */
      }
      throw new Error(googleErrorMessage);
    }
  }, [requireClient, session]);

  const signUp = useCallback(
    async (email: string, password: string, name: string, contactNumber: string) => {
      const profile = validatedProfile(name, contactNumber);
      setGoogleError(null);
      requirePassword(password);
      const result = await accountDeadline(
        requireClient().auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: redirectTo('/account/confirm'),
            data: { tux_name: profile.name, tux_contact_number: profile.contactNumber },
          },
        }),
      );
      if (result.error) throw new Error('Could not create your account. Please try again later.');
      const confirmationPending = !result.data.session;
      setEmailConfirmationPending(confirmationPending);
      if (result.data.session) setSession(result.data.session);
      return { confirmationPending };
    },
    [requireClient],
  );

  const signOut = useCallback(async () => {
    setError(null);
    setGoogleError(null);
    setEmailConfirmationPending(false);
    // The SDK removes the local session and emits SIGNED_OUT before revoking
    // its original refresh token remotely. The subscription above owns identity
    // and recovery state; a late logout result must not clear a newer login.
    const result = await accountDeadline(requireClient().auth.signOut({ scope: 'local' }));
    if (result.error) throw new Error('Could not sign out. Please try again.');
  }, [requireClient]);

  const verifiedSession = useCallback(
    async (expectedUserId: string) => {
      const localClient = requireClient();
      if (recoveryRef.current)
        throw new AccountAuthorityDeniedError(
          'Finish password recovery before using your account.',
        );
      const { data, error } = await accountDeadline(localClient.auth.getSession());
      const expected = data.session;
      if (error || !expected || expected.user.id !== expectedUserId)
        throw new AccountAuthorityDeniedError(
          'The selected account changed. Please sign in again.',
        );
      const user = await verifiedUser(localClient, expected);
      await assertExpectedSession(localClient, expected);
      if (!isVerified(user))
        throw new AccountAuthorityDeniedError('Confirm your email before using your account.');
      return { localClient, expected, user };
    },
    [requireClient],
  );

  const beginGoogleDeletion = useCallback(
    async (subject: string) => {
      if (!googleReturnTo || recoveryRef.current)
        throw new Error('Google verification is currently unavailable.');
      const { localClient, expected } = await verifiedSession(subject);
      const latest = await accountDeadline(localClient.auth.getSession());
      if (latest.error || latest.data.session?.access_token !== expected.access_token)
        throw new Error('The selected account changed.');
      try {
        window.sessionStorage.setItem(googleIntentKey, String(Date.now()));
        const { error } = await accountDeadline(
          localClient.auth.signInWithOAuth({
            provider: 'google',
            options: {
              redirectTo: googleReturnTo,
              scopes: 'openid email profile',
              queryParams: { prompt: 'select_account' },
            },
          }),
        );
        if (error) throw error;
      } catch {
        try {
          window.sessionStorage.removeItem(googleIntentKey);
        } catch {
          /* blocked storage */
        }
        throw new Error('Could not verify with Google. Try again.');
      }
    },
    [verifiedSession],
  );
  const signOutDeletedSubject = useCallback(
    async (subject: string) => {
      const localClient = requireClient();
      const { data, error } = await accountDeadline(localClient.auth.getSession());
      if (error || (data.session && data.session.user.id !== subject)) return false;
      if (data.session)
        await accountDeadline(localClient.auth.signOut({ scope: 'local' })).catch(() => undefined);
      return true;
    },
    [requireClient],
  );

  const saveProfile = useCallback(
    async (name: string, contactNumber: string) => {
      const profile = validatedProfile(name, contactNumber);
      if (!current?.verified) throw new Error('Confirm your email before completing your profile.');
      const { localClient, expected, user } = await verifiedSession(current.user.id);
      const previous = await readProfile(localClient, expected);
      const config = trustedConfig;
      if (!config) throw new Error('Customer accounts are currently unavailable.');
      // Pin the actual write to the verified token. Using the mutable SDK
      // session for INSERT could otherwise write A's profile into B's account
      // if another tab switched accounts while the request was in flight.
      const values = { name: profile.name, contact_number: profile.contactNumber };
      const persist = async (update: boolean) => {
        await assertExpectedSession(localClient, expected);
        const url = new URL(config.url + '/rest/v1/menu_customer_profiles');
        url.searchParams.set('select', profileColumns);
        if (update) url.searchParams.set('user_id', 'eq.' + user.id);
        return accountFetch(url, {
          method: update ? 'PATCH' : 'POST',
          headers: {
            apikey: config.key,
            Authorization: 'Bearer ' + expected.access_token,
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
          },
          cache: 'no-store',
          body: JSON.stringify(values),
        });
      };
      let response = await persist(Boolean(previous));
      if (!previous && response.status === 409) response = await persist(true);
      if (!response.ok) throw new Error('Could not save your profile. Please try again.');
      const savedRows: unknown = await accountDeadline(response.json());
      if (!Array.isArray(savedRows) || savedRows.length !== 1)
        throw new Error('Could not save your profile. Please retry.');
      const saved = parseProfile(savedRows[0], user.id);
      await assertExpectedSession(localClient, expected);
      // The persisted response was parsed for this exact user and the same
      // session was rechecked after the write. Adopt it without restarting
      // account initialization or an unnecessary second network read.
      setIdentity((old) =>
        old?.token === expected.access_token && old.user.id === user.id
          ? { ...old, profile: saved }
          : old,
      );
    },
    [current, verifiedSession],
  );

  const getVerifiedAccessToken = useCallback(
    async (expectedUserId: string) => {
      if (!current?.verified || current.user.id !== expectedUserId || !current.profile) {
        throw new AccountAuthorityDeniedError(
          'Complete the selected account profile before ordering.',
        );
      }
      const { localClient, expected } = await verifiedSession(expectedUserId);
      if (!(await readProfile(localClient, expected)))
        throw new AccountAuthorityDeniedError('Complete your account profile before ordering.');
      await assertExpectedSession(localClient, expected);
      // Return only the token actually verified for the expected subject, never
      // a token from a new session and never fall back silently to guest.
      return expected.access_token;
    },
    [current, verifiedSession],
  );

  const getHistory = useCallback(
    async (expectedUserId: string, cursor?: HistoryCursor) => {
      let token: string;
      try {
        token = await getVerifiedAccessToken(expectedUserId);
      } catch (cause) {
        if (cause instanceof AccountAuthorityDeniedError)
          throw new Error('history_access_denied', { cause });
        throw cause;
      }
      if (!trustedConfig) throw new Error('Customer accounts are currently unavailable.');
      // Explicit bearer pins the RPC to the verified subject even if another tab
      // changes the SDK session while this request is in flight.
      const response = await accountFetch(
        trustedConfig.url + '/rest/v1/rpc/read_tux_menu_customer_history_v1',
        {
          method: 'POST',
          headers: {
            apikey: trustedConfig.key,
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          cache: 'no-store',
          body: JSON.stringify({
            p_before_created_at: cursor?.createdAt ?? null,
            p_before_id: cursor?.requestId ?? null,
            p_limit: 20,
          }),
        },
      );
      if (response.status === 401 || response.status === 403)
        throw new Error('history_access_denied');
      if (!response.ok) throw new Error('Could not load your order history. Please retry.');
      const parsed = parseHistory(await accountDeadline(response.json()));
      const latest = await accountDeadline(requireClient().auth.getSession());
      if (
        latest.error ||
        latest.data.session?.user.id !== expectedUserId ||
        latest.data.session?.access_token !== token
      )
        throw new Error('history_access_denied');
      return parsed;
    },
    [getVerifiedAccessToken, requireClient],
  );

  const addressRequest = useCallback(
    async (
      subject: string,
      path: string,
      body?: Record<string, unknown>,
      noContent = false,
      beforeMutation?: () => void,
    ) => {
      const controller = new AbortController();
      let mutationSent = false;
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AddressRequestDeadlineError(mutationSent));
          controller.abort();
        }, ADDRESS_REQUEST_TIMEOUT_MS);
      });
      const assertActive = () => {
        if (controller.signal.aborted) throw new AddressRequestDeadlineError(mutationSent);
      };
      try {
        return await Promise.race([
          deadline,
          (async () => {
            const token = await getVerifiedAccessToken(subject);
            // Authority may complete after the UI timeout; never send a late mutation.
            assertActive();
            if (!trustedConfig) throw new Error('Customer accounts are currently unavailable.');
            // Verify journal immediately before dispatch, after asynchronous auth.
            beforeMutation?.();
            mutationSent = Boolean(body);
            let response: Response;
            try {
              response = await accountFetch(trustedConfig.url + path, {
                method: body ? 'POST' : 'GET',
                headers: {
                  apikey: trustedConfig.key,
                  Authorization: 'Bearer ' + token,
                  'Content-Type': 'application/json',
                },
                cache: 'no-store',
                signal: controller.signal,
                ...(body ? { body: JSON.stringify(body) } : {}),
              });
            } catch {
              if (mutationSent) throw new AddressRequestDeadlineError(true);
              throw new Error('Could not save or load your address. Please retry.');
            }
            assertActive();
            const latest = await accountDeadline(requireClient().auth.getSession());
            assertActive();
            if (
              latest.error ||
              latest.data.session?.user.id !== subject ||
              latest.data.session?.access_token !== token
            )
              throw new Error('The selected account changed.');
            if (!response.ok) {
              const problem: unknown = await accountDeadline(response.json()).catch(() => null);
              const code =
                problem && typeof problem === 'object' && 'code' in problem ? problem.code : null;
              if (response.status === 409 || code === '40001') throw new AddressConflictError();
              throw new Error('Could not save or load your address. Please retry.');
            }
            if (noContent) return null;
            // Keep the body read under the same deadline. A successful response
            // with a lost body is also an ambiguous mutation result.
            let result: unknown;
            try {
              result = await accountDeadline(response.json());
            } catch {
              if (mutationSent) throw new AddressRequestDeadlineError(true);
              throw new Error('Could not save or load your address. Please retry.');
            }
            assertActive();
            const afterBody = await accountDeadline(requireClient().auth.getSession());
            assertActive();
            if (
              afterBody.error ||
              afterBody.data.session?.user.id !== subject ||
              afterBody.data.session?.access_token !== token
            )
              throw new Error('The selected account changed.');
            return result;
          })(),
        ]);
      } finally {
        clearTimeout(timer!);
        controller.abort();
      }
    },
    [getVerifiedAccessToken, requireClient],
  );
  const getSavedAddresses = useCallback(
    async (subject: string) => {
      const rows = await addressRequest(
        subject,
        '/rest/v1/menu_customer_saved_addresses?select=id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude,revision&auth_user_id=eq.' +
          encodeURIComponent(subject) +
          '&order=created_at.desc,id&limit=20',
      );
      if (!Array.isArray(rows) || rows.length > 20) throw new Error('Invalid saved addresses.');
      return rows.map((row) => parseSavedAddress(row, subject));
    },
    [addressRequest],
  );
  const saveAddress = useCallback(
    async (
      subject: string,
      id: string,
      expectedRevision: number,
      draft: SavedAddressDraft,
      reconcile = false,
    ) => {
      const a = validateSavedAddress(draft);
      if (reconcile) {
        let rows: SavedAddress[];
        try {
          rows = await getSavedAddresses(subject);
        } catch {
          throw new AddressSaveUncertainError();
        }
        const previous = rows.find((row) => row.id === id);
        // Canonical owner-scoped read proves exact identity and field values.
        if (
          previous &&
          (previous.revision === expectedRevision || previous.revision === expectedRevision + 1) &&
          previous.address === a.address &&
          previous.buildingNumber === a.buildingNumber &&
          previous.apartmentNumber === a.apartmentNumber &&
          previous.landmark === a.landmark &&
          previous.latitude === a.latitude &&
          previous.longitude === a.longitude
        )
          return previous;
        if (
          (previous && previous.revision !== expectedRevision) ||
          (!previous && expectedRevision !== 0)
        )
          throw new AddressConflictError();
        // Otherwise replay exactly the same id/revision/payload. The SQL advisory
        // lock and exact replay contract serialize with an earlier in-flight save.
      }
      try {
        const response = await addressRequest(
          subject,
          '/rest/v1/rpc/save_tux_menu_customer_address_v1',
          {
            p_id: id,
            p_expected_revision: expectedRevision,
            p_address: a.address,
            p_building_number: a.buildingNumber,
            p_apartment_number: a.apartmentNumber,
            p_landmark: a.landmark,
            p_latitude: a.latitude,
            p_longitude: a.longitude,
          },
          false,
          expectedRevision === 0 ? () => assertDurableNewAddressDraft(subject, id, a) : undefined,
        );
        try {
          return parseSavedAddress(response, subject);
        } catch {
          throw new AddressSaveUncertainError();
        }
      } catch (error) {
        if (error instanceof AddressRequestDeadlineError && error.mutationSent)
          throw new AddressSaveUncertainError();
        throw error;
      }
    },
    [addressRequest, getSavedAddresses],
  );
  const removeAddress = useCallback(
    async (subject: string, id: string, revision: number) => {
      await addressRequest(
        subject,
        '/rest/v1/rpc/remove_tux_menu_customer_address_v1',
        {
          p_id: id,
          p_expected_revision: revision,
        },
        true,
      );
    },
    [addressRequest],
  );
  const changePassword = useCallback(
    async (currentPassword: string, password: string) => {
      if (!current?.verified || !currentPassword) throw new Error('Enter your current password.');
      requirePassword(password);
      const { localClient, expected } = await verifiedSession(current.user.id);
      const latest = await accountDeadline(localClient.auth.getSession());
      if (latest.error || latest.data.session?.access_token !== expected.access_token)
        throw new Error('The selected account changed.');
      if (!trustedConfig) throw new Error('Customer accounts are currently unavailable.');
      // Pin the verified bearer explicitly; GoTrue validates current_password on the same account.
      const response = await accountFetch(trustedConfig.url + '/auth/v1/user', {
        method: 'PUT',
        headers: {
          apikey: trustedConfig.key,
          Authorization: 'Bearer ' + expected.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ current_password: currentPassword, password }),
        cache: 'no-store',
      });
      if (!response.ok)
        throw new Error('Could not change your password. Check your current password.');
    },
    [current, verifiedSession],
  );

  const requestPasswordReset = useCallback(
    async (email: string) => {
      const result = await accountDeadline(
        requireClient().auth.resetPasswordForEmail(email.trim(), {
          redirectTo: redirectTo('/account/reset'),
        }),
      );
      if (result.error)
        throw new Error('Could not request a reset right now. Please try again later.');
    },
    [requireClient],
  );

  const updatePassword = useCallback(
    async (password: string) => {
      const grant = recoveryAuthority;
      if (!grant || recoveryRef.current !== grant)
        throw new Error('Open the password reset link from your email first.');
      requirePassword(password);
      const localClient = requireClient();
      const assertRecovery = async () => {
        const { data, error } = await accountDeadline(localClient.auth.getSession());
        if (
          error ||
          recoveryRef.current !== grant ||
          !matchesRecovery(grant, data.session) ||
          !data.session
        )
          throw new Error('The recovery session changed. Request a new reset link.');
        return data.session;
      };
      const expected = await assertRecovery();
      const user = await verifiedUser(localClient, expected);
      if (!isVerified(user)) throw new Error('Confirm your email before resetting your password.');
      await assertRecovery();
      if (!trustedConfig) throw new Error('Customer accounts are currently unavailable.');
      // Never use mutable SDK storage to choose the target of an in-flight recovery.
      const response = await accountFetch(trustedConfig.url + '/auth/v1/user', {
        method: 'PUT',
        headers: {
          apikey: trustedConfig.key,
          Authorization: 'Bearer ' + grant.accessToken,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify({ password }),
      });
      if (!response.ok)
        throw new Error('Could not update your password. Request a new reset link.');
      if (recoveryRef.current !== grant) throw new Error('The selected account changed.');
      clearRecovery();
      setRevision((value) => value + 1);
    },
    [recoveryAuthority, requireClient, clearRecovery],
  );

  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const value = useMemo<AccountState>(
    () =>
      !client
        ? trustedConfig
          ? { ...disabled, loading: checking, error }
          : disabled
        : {
            configured: true,
            googleEnabled: Boolean(googleReturnTo && !session),
            googleError,
            googleOnly: Boolean(
              approved &&
              current?.user.app_metadata?.provider === 'google' &&
              !(
                Array.isArray(current.user.app_metadata?.providers) &&
                current.user.app_metadata.providers.includes('email')
              ),
            ),
            signInWithGoogle,
            beginGoogleDeletion,
            signOutDeletedSubject,
            loading,
            verified: approved,
            userId: approved ? (current?.user.id ?? null) : null,
            email: current?.user.email ?? null,
            profile: approved ? (current?.profile ?? null) : null,
            error,
            recovery,
            emailConfirmationPending,
            signIn,
            signUp,
            changePassword,
            getSavedAddresses,
            saveAddress,
            removeAddress,
            signOut,
            saveProfile,
            requestPasswordReset,
            updatePassword,
            getVerifiedAccessToken,
            getHistory,
            retry,
          },
    [
      client,
      checking,
      googleError,
      session,
      signInWithGoogle,
      beginGoogleDeletion,
      signOutDeletedSubject,
      loading,
      approved,
      current,
      error,
      recovery,
      emailConfirmationPending,
      signIn,
      signUp,
      changePassword,
      getSavedAddresses,
      saveAddress,
      removeAddress,
      signOut,
      saveProfile,
      requestPasswordReset,
      updatePassword,
      getVerifiedAccessToken,
      getHistory,
      retry,
    ],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCustomerAccount(): AccountState {
  return useContext(Context);
}
