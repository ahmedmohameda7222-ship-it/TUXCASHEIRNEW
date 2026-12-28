export type EmailAction = { readonly type: 'signup' | 'recovery'; readonly tokenHash: string };
export const emailActionPath = '/account/email-action';

/** A token hash is a bearer secret. Accept only the two exact action types,
 * no arbitrary redirects, duplicates, extra parameters or query transport. */
export function parseEmailAction(fragment: string): EmailAction | null {
  if (!fragment.startsWith('#') || fragment.length > 200) return null;
  const params = new URLSearchParams(fragment.slice(1));
  if (
    Array.from(params.keys()).length !== 2 ||
    params.getAll('type').length !== 1 ||
    params.getAll('token_hash').length !== 1
  )
    return null;
  const type = params.get('type');
  const tokenHash = params.get('token_hash');
  // Current GoTrue uses a hex SHA224 token, optionally prefixed pkce_.
  // Allow future 64-hex transport without accepting arbitrary URL text.
  if (
    (type !== 'signup' && type !== 'recovery') ||
    !tokenHash ||
    !/^(?:pkce_)?(?:[0-9a-f]{56}|[0-9a-f]{64})$/.test(tokenHash)
  )
    return null;
  return { type, tokenHash };
}

export function captureEmailAction(
  location: { pathname: string; search: string; hash: string },
  replace: (cleanPath: string) => void,
): EmailAction | null {
  if (location.pathname !== emailActionPath) return null;
  // Strip even invalid input, before the main SDK initializes. No query
  // form is supported, because URLs may appear in server request logs.
  const value = location.search === '' ? parseEmailAction(location.hash) : null;
  if (location.search || location.hash) replace(emailActionPath);
  return value;
}
