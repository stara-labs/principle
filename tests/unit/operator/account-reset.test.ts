import assert from 'node:assert/strict';
import test from 'node:test';
import { providers } from '../../../apps/operator/accounts/providers.ts';

const uid = 'existing';
const email = 'manager@example.test';
const config = { project:'fixture', tenantId:'operators', origin:'https://admin.example.test',
  sender:'mail@example.test', resendKey:'fixture' };

function reset(reply: object) {
  const service = providers(config, async url => {
    const address = String(url);
    if (address.startsWith('http://metadata.google.internal/')) {
      return Response.json({ token_type:'Bearer',access_token:'fixture' });
    }
    if (address.endsWith(':lookup')) {
      return Response.json({users:[{email, localId:uid, tenantId:config.tenantId,emailVerified:true}]});
    }
    if (!address.endsWith(':sendOobCode')) throw new Error('Unexpected provider call');
    return Response.json(reply);
  });
  return service.reset(email,uid,'192.0.2.1');
}

for (const [name,reply] of [
  ['empty acknowledgment',{}],
  ['different address',{email:'other@example.test'}],
  ['returned action link',{email,oobLink:'unexpected'}],
  ['returned reset code',{email,oobCode:'unexpected'}],
] as const) {
  test('password reset remains unconfirmed for ' + name, () => assert.rejects(reset(reply),/Reset unconfirmed/));
}
