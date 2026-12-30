import { providers } from '../../../../apps/operator/accounts/providers.ts';
import { origin } from './identity.mjs';

function capturedProviders(existing) {
  const messages = [];
  const users = new Map([[existing.uid, {
    localId: existing.uid, tenantId: 'operators-only', email: existing.email, disabled: true,
  }]]);
  const resets = [];
  const behavior = { loseResponse: false };
  const provider = providers({
    origin, project: 'operator-fixture', tenantId: 'operators-only', sender: 'sender@example.test', resendKey: 'fixture',
  }, async (url, options) => {
    if (url.startsWith('http://metadata.google.internal/')) {
      return Response.json({ access_token: 'disposable', token_type: 'Bearer' });
    }
    const body = JSON.parse(options.body);
    if (url === 'https://api.resend.com/emails') {
      messages.push(body);
      if (behavior.loseResponse) throw new Error('Unconfirmed');
      return Response.json({ id: 'accepted' });
    }
    const endpoint = 'https://identitytoolkit.googleapis.com/v1/projects/operator-fixture/tenants/operators-only/accounts';
    if (url === endpoint + ':lookup') {
      const usersFound = behavior.uncertainLookup ? [] : [users.get(body.localId[0])];
      return Response.json({ users: usersFound });
    }
    if (url === endpoint + ':sendOobCode' && body.requestType === 'PASSWORD_RESET' && body.userIp === '192.0.2.1' && !body.returnOobLink) {
      resets.push(body.email);
      return Response.json({ email: body.email });
    }
    if (url === endpoint + ':update' && body.disableUser === false) {
      const user = users.get(body.localId);
      Object.assign(user, { disabled: false, emailVerified: body.emailVerified, password: body.password });
      return Response.json({ localId: user.localId });
    }
    if (url === endpoint && !users.has(body.localId)) {
      users.set(body.localId, { ...body, tenantId: 'operators-only' });
      return Response.json({ localId: body.localId });
    }
    throw new Error('Unsupported provider operation');
  });
  return { provider, messages, users, resets, behavior };
}

export { capturedProviders };
