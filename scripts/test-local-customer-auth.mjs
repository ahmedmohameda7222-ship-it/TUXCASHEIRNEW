// Opt-in local-only real Supabase Auth / Mailpit acceptance. This script
// never uses a hosted Supabase project, never prints credentials or links.
// It requires the complete local migration chain including guest and account.
import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { URL } from 'node:url';
const { fetch } = globalThis;
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';

if (process.env.TEST_LOCAL_AUTH_MAILPIT !== '1')
  throw new Error('Opt in only for a disposable local Auth/Mailpit instance.');
function localOrigin(value, name) {
  const url = new URL(value ?? '');
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(name + ' must be a loopback origin.');
  return url.origin;
}
const api = localOrigin(process.env.TEST_SUPABASE_URL, 'TEST_SUPABASE_URL');
const mail = localOrigin(process.env.TEST_MAILPIT_URL, 'TEST_MAILPIT_URL');
const menu = localOrigin(process.env.TEST_MENU_ORIGIN, 'TEST_MENU_ORIGIN');
const key = process.env.TEST_SUPABASE_PUBLISHABLE_KEY;
assert.ok(key && !key.startsWith('sb_secret_'), 'Public Auth key required');
if (!key.startsWith('sb_publishable_')) {
  const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(claims.role, 'anon', 'Local Auth test requires anon/publishable key');
}
const client = () => {
  const memory = new Map();
  return createClient(api, key, {
    auth: {
      flowType: 'pkce',
      detectSessionInUrl: false,
      autoRefreshToken: false,
      persistSession: true,
      // Separate browser-equivalent session and PKCE verifier per customer.
      storage: {
        getItem: (name) => memory.get(name) ?? null,
        setItem: (name, value) => memory.set(name, value),
        removeItem: (name) => memory.delete(name),
      },
      storageKey: 'tux-test-' + randomUUID(),
    },
  });
};
const seen = new Set();
async function linkFromMail(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(mail + '/api/v1/messages');
    assert.ok(response.ok, 'Local Mailpit API unavailable');
    const listing = await response.json();
    for (const envelope of listing.messages ?? []) {
      if (seen.has(envelope.ID) || !envelope.To?.some((recipient) => recipient.Address === email))
        continue;
      const message = await fetch(mail + '/api/v1/message/' + encodeURIComponent(envelope.ID));
      assert.ok(message.ok, 'Local Mailpit message unavailable');
      const body = await message.json();
      const text = ((body.Text ?? '') + ' ' + (body.HTML ?? '')).replaceAll('&amp;', '&');
      const candidate = (text.match(/https?:\/\/[^\s<>"']+/g) ?? [])
        .map((raw) => {
          try {
            return new URL(raw);
          } catch {
            return null;
          }
        })
        .find((url) => url?.origin === api && url.pathname === '/auth/v1/verify');
      if (candidate) {
        seen.add(envelope.ID);
        return candidate;
      }
    }
    await sleep(1000);
  }
  throw new Error('Local verification/reset message not received. Check Mailpit and Auth config.');
}
async function exchangeMessage(authClient, email, callbackPath) {
  const verifyLink = await linkFromMail(email);
  const redirect = await fetch(verifyLink, { redirect: 'manual' });
  assert.ok(
    [302, 303, 307].includes(redirect.status),
    'Auth verify must redirect to approved local Menu',
  );
  const callback = new URL(redirect.headers.get('location') ?? '', api);
  assert.equal(callback.origin, menu, 'Auth redirect origin mismatch');
  assert.equal(callback.pathname, callbackPath, 'Auth redirect route mismatch');
  const code = callback.searchParams.get('code');
  assert.ok(code, 'PKCE authorization code missing');
  const flowId = callback.searchParams.get('sb_flow_id');
  const exchange = await authClient.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined,
  );
  assert.ok(!exchange.error && exchange.data.session, 'PKCE code exchange failed');
  const user = await authClient.auth.getUser();
  assert.ok(
    !user.error && user.data.user?.email_confirmed_at,
    'Email confirmation not authoritative',
  );
  return user.data.user;
}
async function signup(authClient, email, password, name, sharedNumber) {
  const signupResult = await authClient.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: menu + '/account/confirm' },
  });
  assert.ok(!signupResult.error, 'Local sign-up failed');
  assert.equal(signupResult.data.session, null, 'Email auto-confirm unexpectedly enabled');
  const early = await authClient.auth.signInWithPassword({ email, password });
  assert.ok(early.error && !early.data.session, 'Unconfirmed login accepted');
  const user = await exchangeMessage(authClient, email, '/account/confirm');
  const profile = await authClient
    .from('menu_customer_profiles')
    .insert({ name, contact_number: sharedNumber })
    .select('user_id,name,contact_number')
    .single();
  assert.ok(!profile.error, 'Verified account profile insert failed');
  assert.equal(profile.data.user_id, user.id, 'Profile did not bind auth subject');
  return user;
}
const a = client(),
  b = client(),
  anon = client();
const tag = randomUUID();
const emailA = 'tux-a-' + tag + '@example.invalid';
const emailB = 'tux-b-' + tag + '@example.invalid';
const password = 'Local-QA-' + randomUUID();
const aUser = await signup(a, emailA, password, 'Account A', '01012345678');
const bUser = await signup(b, emailB, password, 'Account B', '01012345678');
assert.notEqual(aUser.id, bUser.id);
const otherProfile = await b
  .from('menu_customer_profiles')
  .select('user_id')
  .eq('user_id', aUser.id);
assert.ok(
  !otherProfile.error && otherProfile.data.length === 0,
  'Same-number customer leaks another profile',
);
const own = await b.from('menu_customer_profiles').select('user_id');
assert.ok(!own.error && own.data.length === 1 && own.data[0].user_id === bUser.id);
const authHistory = await b.rpc('read_tux_menu_customer_history_v1');
assert.ok(
  !authHistory.error && authHistory.data.orders.length === 0,
  'New account history is not empty',
);
const anonHistory = await anon.rpc('read_tux_menu_customer_history_v1');
assert.ok(anonHistory.error, 'Anonymous caller can invoke account history');
const directOrders = await b.from('online_order_requests').select('id').limit(1);
assert.ok(directOrders.error || directOrders.data.length === 0, 'Outsider received another order');
const probe = await b.rpc('read_tux_operations_revision_probe_v1', {
  p_auth_user_id: bUser.id,
  p_device_id: randomUUID(),
});
assert.ok(probe.error, 'Customer can execute privileged Operations RPC');

// Verify GoTrue itself enforces current-password proof, not only the Menu UI.
// Direct PUT mirrors the application's pinned bearer rather than relying on SDK target selection.
async function pinnedPasswordUpdate(authClient, expectedUser, values) {
  const { data, error } = await authClient.auth.getSession();
  assert.ok(!error && data.session?.user.id === expectedUser.id, 'Local password session changed');
  return fetch(api + '/auth/v1/user', {
    method: 'PUT',
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + data.session.access_token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(values),
    cache: 'no-store',
    redirect: 'error',
  });
}
const bPassword = 'Local-Change-' + randomUUID();
const bNoProof = await pinnedPasswordUpdate(b, bUser, { password: bPassword });
assert.ok(
  !bNoProof.ok,
  'Server accepted password change without current password; configure auth.email.require_current_password',
);
const bWrong = await pinnedPasswordUpdate(b, bUser, {
  password: bPassword,
  current_password: 'incorrect-' + randomUUID(),
});
assert.ok(!bWrong.ok, 'Server accepted wrong current password');
const bChanged = await pinnedPasswordUpdate(b, bUser, {
  password: bPassword,
  current_password: password,
});
assert.ok(bChanged.ok, 'Server rejected correct current password');
assert.ok(!(await b.auth.signOut({ scope: 'local' })).error);
assert.ok(
  (await b.auth.signInWithPassword({ email: emailB, password })).error,
  'Old password still works for normal change',
);
assert.ok(
  !(await b.auth.signInWithPassword({ email: emailB, password: bPassword })).error,
  'New normal password failed',
);

const logout = await a.auth.signOut({ scope: 'local' });
assert.ok(!logout.error, 'Local sign-out failed');
const reset = await a.auth.resetPasswordForEmail(emailA, { redirectTo: menu + '/account/reset' });
assert.ok(!reset.error, 'Local password reset request failed');
await exchangeMessage(a, emailA, '/account/reset');
const newPassword = 'Local-Reset-' + randomUUID();
const changed = await pinnedPasswordUpdate(a, aUser, { password: newPassword });
assert.ok(changed.ok, 'Recovery password update failed without current password');
assert.ok(!(await a.auth.signOut({ scope: 'local' })).error);
const oldLogin = await a.auth.signInWithPassword({ email: emailA, password });
assert.ok(oldLogin.error && !oldLogin.data.session, 'Old password still works');
const newLogin = await a.auth.signInWithPassword({ email: emailA, password: newPassword });
assert.ok(!newLogin.error && newLogin.data.user?.id === aUser.id, 'New password failed');
assert.ok(!(await a.auth.signOut({ scope: 'local' })).error);
assert.ok(!(await b.auth.signOut({ scope: 'local' })).error);
console.log(
  'PASS: real local email confirmation, PKCE sign-in, same-number profile isolation, anonymous history denial, outsider RPC denial, server-enforced current-password changes, password recovery and sign-out. No order created.',
);
