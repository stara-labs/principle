import type { AccountReader } from './identity.ts';

// A dedicated read-only service identity supplies a short-lived OAuth token.
// Never derive the provider origin, project or callback from request input.
function managedAccounts(project: string, accessToken: () => Promise<string>): AccountReader {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new Error('Invalid identity project');
  return async (key, signal) => {
    if (key.project !== project || !/^[A-Za-z0-9_-]{1,128}$/.test(key.tenant)) return null;
    const credential = await accessToken();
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
    const user = data?.users?.[0];
    if (!Array.isArray(data?.users) || data.users.length !== 1 ||
        user?.localId !== key.subject || user.tenantId !== key.tenant ||
        typeof user.email !== 'string' || user.emailVerified !== true ||
        user.disabled !== false || typeof user.validSince !== 'string' ||
        !/^[1-9][0-9]{0,12}$/.test(user.validSince)) return null;
    return { ...key, email: user.email, emailVerified: true, disabled: false, validAfterSeconds: Number(user.validSince) };
  };
}

export { managedAccounts };
