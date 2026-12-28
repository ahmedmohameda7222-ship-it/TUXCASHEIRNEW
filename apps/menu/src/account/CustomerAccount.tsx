import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  accountConfiguration,
  parseHistory,
  parseProfile,
  validatedProfile,
  type AccountProfile,
  type HistoryCursor,
  type HistoryPage,
} from './accountContract';

type Identity = { token: string; user: User; verified: boolean; profile: AccountProfile | null };
type AccountState = {
  configured: boolean;
  loading: boolean;
  verified: boolean;
  userId: string | null;
  email: string | null;
  profile: AccountProfile | null;
  error: string | null;
  recovery: boolean;
  emailConfirmationPending: boolean;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string): Promise<void>;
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
const trustedConfig = accountConfiguration({
  VITE_MENU_CUSTOMER_AUTH_ENABLED: import.meta.env.VITE_MENU_CUSTOMER_AUTH_ENABLED,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});

let singletonPromise: Promise<SupabaseClient> | null = null;
async function getClient(): Promise<SupabaseClient | null> {
  const config = trustedConfig;
  if (!config || typeof window === 'undefined') return null;
  // The account SDK is lazy: guest customers never download it when auth is off.
  singletonPromise ??= import('@supabase/supabase-js')
    .then(({ createClient }) =>
      createClient(config.url, config.key, {
        auth: {
          flowType: 'pkce',
          detectSessionInUrl: true,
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
  return singletonPromise;
}

async function verifiedUser(client: SupabaseClient, expected: Session): Promise<User> {
  const { data, error } = await client.auth.getUser(expected.access_token);
  const user = data.user;
  if (error || !user || user.id !== expected.user.id)
    throw new Error('Your session expired. Sign in again.');
  return user;
}
const isVerified = (user: User) => Boolean(user.email && user.email_confirmed_at);
async function readProfile(client: SupabaseClient, userId: string): Promise<AccountProfile | null> {
  const { data, error } = await client
    .from('menu_customer_profiles')
    .select(profileColumns)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('Could not load your profile. Please retry.');
  return parseProfile(data, userId);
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
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(Boolean(trustedConfig));
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [emailConfirmationPending, setEmailConfirmationPending] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!trustedConfig) return;
    let active = true;
    void getClient()
      .then((value) => {
        if (active) setClient(value);
      })
      .catch(() => {
        if (active) {
          setSession(null);
          setChecking(false);
          setError('Could not initialize customer accounts. You can still order as a guest.');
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
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      observed = true;
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      if (!next) {
        setIdentity(null);
        setError(null);
        setChecking(false);
        setRecovery(false);
      }
      setSession(next);
    });
    // INITIAL_SESSION is delivered by the SDK, including PKCE callback
    // resolution. A failed initialization must not leave the UI spinning.
    void client.auth
      .getSession()
      .then(({ error: sessionError }) => {
        if (sessionError) throw sessionError;
      })
      .catch(() => {
        if (active && !observed) {
          setSession(null);
          setChecking(false);
          setError('Could not restore your sign-in. Please try again.');
        }
      });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client]);

  useEffect(() => {
    if (!client || !session) return;
    let active = true;
    setChecking(true);
    setError(null);
    const expected = session;
    void (async () => {
      try {
        const user = await verifiedUser(client, expected);
        const verified = isVerified(user);
        const profile = verified ? await readProfile(client, user.id) : null;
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
      const result = await auth.signInWithPassword({ email: email.trim(), password });
      if (result.error) {
        // Do not distinguish a non-existent account from a rejected credential.
        throw new Error('Could not sign in. Check your email, password and email confirmation.');
      }
      setRecovery(false);
      setEmailConfirmationPending(false);
      setSession(result.data.session);
    },
    [requireClient],
  );

  const signUp = useCallback(
    async (email: string, password: string) => {
      requirePassword(password);
      const result = await requireClient().auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: redirectTo('/account/confirm') },
      });
      if (result.error) throw new Error('Could not start account registration. Please try later.');
      setEmailConfirmationPending(true);
      if (result.data.session) setSession(result.data.session);
    },
    [requireClient],
  );

  const signOut = useCallback(async () => {
    const result = await requireClient().auth.signOut({ scope: 'local' });
    if (result.error) throw new Error('Could not sign out. Please try again.');
    setSession(null);
    setIdentity(null);
    setRecovery(false);
    setError(null);
    setEmailConfirmationPending(false);
  }, [requireClient]);

  const verifiedSession = useCallback(
    async (expectedUserId: string) => {
      const localClient = requireClient();
      if (recovery) throw new Error('Finish password recovery before using your account.');
      const { data, error } = await localClient.auth.getSession();
      const expected = data.session;
      if (error || !expected || expected.user.id !== expectedUserId)
        throw new Error('The selected account changed. Please sign in again.');
      const user = await verifiedUser(localClient, expected);
      if (!isVerified(user)) throw new Error('Confirm your email before using your account.');
      return { localClient, expected, user };
    },
    [requireClient, recovery],
  );

  const saveProfile = useCallback(
    async (name: string, contactNumber: string) => {
      const profile = validatedProfile(name, contactNumber);
      if (!current?.verified) throw new Error('Confirm your email before completing your profile.');
      const { localClient, expected, user } = await verifiedSession(current.user.id);
      const previous = await readProfile(localClient, user.id);
      const config = trustedConfig;
      if (!config) throw new Error('Customer accounts are currently unavailable.');
      // Pin the actual write to the verified token. Using the mutable SDK
      // session for INSERT could otherwise write A's profile into B's account
      // if another tab switched accounts while the request was in flight.
      const values = { name: profile.name, contact_number: profile.contactNumber };
      const persist = (update: boolean) => {
        const url = new URL(config.url + '/rest/v1/menu_customer_profiles');
        url.searchParams.set('select', profileColumns);
        if (update) url.searchParams.set('user_id', 'eq.' + user.id);
        return fetch(url, {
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
      const savedRows: unknown = await response.json();
      if (!Array.isArray(savedRows) || savedRows.length !== 1)
        throw new Error('Could not save your profile. Please retry.');
      const saved = parseProfile(savedRows[0], user.id);
      const latest = await localClient.auth.getSession();
      if (latest.error || latest.data.session?.user.id !== user.id)
        throw new Error('The selected account changed.');
      setIdentity((old) =>
        old?.token === expected.access_token && old.user.id === user.id
          ? { ...old, profile: saved }
          : old,
      );
      setRevision((value) => value + 1);
    },
    [current, verifiedSession],
  );

  const getVerifiedAccessToken = useCallback(
    async (expectedUserId: string) => {
      if (!current?.verified || current.user.id !== expectedUserId || !current.profile) {
        throw new Error('Complete the selected account profile before ordering.');
      }
      const { localClient, expected, user } = await verifiedSession(expectedUserId);
      if (!(await readProfile(localClient, user.id)))
        throw new Error('Complete your account profile before ordering.');
      const latest = await localClient.auth.getSession();
      if (latest.error || latest.data.session?.user.id !== expectedUserId) {
        throw new Error('The selected account changed. Sign in again.');
      }
      // Return only the token actually verified for the expected subject, never
      // a token from a new session and never fall back silently to guest.
      return expected.access_token;
    },
    [current, verifiedSession],
  );

  const getHistory = useCallback(
    async (expectedUserId: string, cursor?: HistoryCursor) => {
      const token = await getVerifiedAccessToken(expectedUserId);
      if (!trustedConfig) throw new Error('Customer accounts are currently unavailable.');
      // Explicit bearer pins the RPC to the verified subject even if another tab
      // changes the SDK session while this request is in flight.
      const response = await fetch(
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
      if (!response.ok) throw new Error('Could not load your order history. Please retry.');
      const parsed = parseHistory(await response.json());
      const latest = await requireClient().auth.getSession();
      if (latest.error || latest.data.session?.user.id !== expectedUserId)
        throw new Error('The selected account changed.');
      return parsed;
    },
    [getVerifiedAccessToken, requireClient],
  );

  const requestPasswordReset = useCallback(
    async (email: string) => {
      const result = await requireClient().auth.resetPasswordForEmail(email.trim(), {
        redirectTo: redirectTo('/account/reset'),
      });
      if (result.error)
        throw new Error('Could not request a reset right now. Please try again later.');
    },
    [requireClient],
  );

  const updatePassword = useCallback(
    async (password: string) => {
      if (!recovery) throw new Error('Open the password reset link from your email first.');
      requirePassword(password);
      const localClient = requireClient();
      const result = await localClient.auth.updateUser({ password });
      if (result.error)
        throw new Error('Could not update your password. Request a new reset link.');
      setRecovery(false);
      setRevision((value) => value + 1);
    },
    [recovery, requireClient],
  );

  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const value = useMemo<AccountState>(
    () =>
      !client
        ? disabled
        : {
            configured: true,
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
      loading,
      approved,
      current,
      error,
      recovery,
      emailConfirmationPending,
      signIn,
      signUp,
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
