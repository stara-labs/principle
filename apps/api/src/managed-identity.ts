import type { AccountKey, AccountReader } from './identity.ts';

type AccessTokenSource = (signal: AbortSignal) => Promise<string>;

function verifiedAccount(users: unknown, key: AccountKey) {
  if (!Array.isArray(users) || users.length !== 1) return null;
  const [user] = users;
  if (user?.localId !== key.subject || user.tenantId !== key.tenant) return null;
  if (typeof user.email !== 'string' || user.emailVerified !== true) return null;
  // Identity Platform may omit the default false value for enabled accounts.
  if ('disabled' in user && user.disabled !== false) return null;
  if (typeof user.validSince !== 'string' || !/^[1-9][0-9]{0,12}$/.test(user.validSince)) return null;
  return { ...key, email: user.email, emailVerified: true, disabled: false, validAfterSeconds: Number(user.validSince) };
}

// A dedicated read-only service identity supplies a short-lived OAuth token.
// Never derive the provider origin, project or callback from request input.
function managedAccounts(project: string, accessToken: AccessTokenSource, tenants?: readonly string[]): AccountReader {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new Error('Invalid identity project');
  return async (key, signal) => {
    if (key.project !== project || !/^[A-Za-z0-9_-]{1,128}$/.test(key.tenant)) return null;
    if (tenants && !tenants.includes(key.tenant)) return null;
    if (signal.aborted) return null;
    const credential = await accessToken(signal);
    if (!credential || signal.aborted) return null;
    const endpoint = 'https://identitytoolkit.googleapis.com/v1/projects/' + project +
      '/tenants/' + key.tenant + '/accounts:lookup';
    const response = await fetch(endpoint, {
      method: 'POST', signal, redirect: 'error', cache: 'no-store',
      headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
      body: JSON.stringify({ localId: [key.subject] }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return verifiedAccount(data?.users, key);
  };
}

export { managedAccounts };
export type { AccessTokenSource };
