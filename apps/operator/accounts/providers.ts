type Config = { project: string; tenantId: string; origin: string; sender: string; resendKey: string };
const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const request = { redirect: 'error', cache: 'no-store' } as const;
type Delivery = 'accepted' | 'unknown' | 'failed';

function providers(config: Config, send: typeof fetch = fetch) {
  const tenant = 'https://identitytoolkit.googleapis.com/v1/projects/' + config.project + '/tenants/' + config.tenantId;

  async function google(path: string, body: object) {
    const signal = AbortSignal.timeout(6000);
    const credentials = await send(metadata, { ...request, signal, headers: { 'Metadata-Flavor': 'Google' } });
    if (!credentials.ok) throw new Error('Credentials unavailable');
    const token = await credentials.json();
    if (token?.token_type !== 'Bearer' || !token.access_token) throw new Error('Invalid credentials');
    const response = await send(tenant + '/accounts' + path, {
      ...request, method: 'POST', signal, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.access_token },
    });
    if (!response.ok) throw new Error('Tenant operation unconfirmed');
    return response.json();
  }

  async function lookup(email: string, uid: string) {
    const { users } = await google(':lookup', { localId: [uid] });
    const user = users?.[0];
    if (users?.length !== 1 || user?.localId !== uid || user.email !== email || user.tenantId !== config.tenantId) {
      throw new Error('Unconfirmed tenant identity');
    }
    return user;
  }

  async function enroll(email: string, uid: string | null, actor: string, password: string) {
    // Only the pre-authorized UID may be adopted. Never repurpose an account found by address.
    const localId = uid ?? actor;
    if (uid) {
      const user = await lookup(email, uid);
      if (!unusedIdentity(user)) {
        throw new Error('Existing identity requires review');
      }
      await google(':update', { localId, password, emailVerified: true, disableUser: false });
    } else {
      const created = await google('', { localId, email, password, emailVerified: true });
      if (created.localId !== localId) throw new Error('Unexpected identity');
    }
    const current = await lookup(email, localId);
    if (current.disabled || current.emailVerified !== true || current.mfaInfo?.length) throw new Error('Setup unavailable');
    return localId;
  }

  async function reset(email: string, uid: string, userIp: string) {
    const user = await lookup(email, uid);
    if (user.disabled || user.emailVerified !== true) throw new Error('Reset unavailable');
    const reply = await google(':sendOobCode', { requestType: 'PASSWORD_RESET', email, userIp });
    if (reply?.email !== email || 'oobLink' in reply || 'oobCode' in reply) throw new Error('Reset unconfirmed');
  }

  async function canReopen(email: string, uid: string) {
    const user = await lookup(email, uid);
    return user.emailVerified === true && (!('disabled' in user) || user.disabled === false)
      && emptyList(user.mfaInfo);
  }

  return { invite: invitations(config, send), enroll, reset, canReopen };
}

function invitations(config: Config, send: typeof fetch) {
  return async function invite(email: string, code: string, attempt: string): Promise<Delivery> {
    const text = [
      'You have been invited to Principle operator administration in staging.',
      'Sign in with this Google work account at ' + config.origin + '/internal/operators/setup',
      'Enter this one-time invitation code within 24 hours:', code,
      'Choose your password and set up your authenticator. Never share this code.',
      'If you did not expect this invitation, contact your administrator.',
    ].join('\n\n');
    try {
      const response = await send('https://api.resend.com/emails', {
        ...request, method: 'POST', signal: AbortSignal.timeout(6000),
        headers: { Authorization: 'Bearer ' + config.resendKey, 'Content-Type': 'application/json', 'Idempotency-Key': attempt },
        body: JSON.stringify({ from: config.sender, to: [email], subject: 'Set up your Principle operator account', text }),
      });
      if ([400,401,403,422].includes(response.status)) return 'failed';
      if (response.ok) {
        const { id } = await response.json();
        if (typeof id === 'string' && id.length > 0) return 'accepted';
      }
    } catch {
      // A timeout may follow provider acceptance. Never submit another message automatically.
    }
    return 'unknown';
  }
}

function unusedIdentity(user: Record<string, unknown>) {
  return user.disabled === true && user.emailVerified !== true && !user.lastLoginAt && !user.passwordUpdatedAt &&
    emptyList(user.mfaInfo) && emptyList(user.providerUserInfo);
}

function emptyList(items: unknown) {
  return items === undefined || (Array.isArray(items) && items.length === 0);
}

export { providers };
