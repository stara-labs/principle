import { generateKeyPair, SignJWT } from 'jose';
import { principal } from '../../../../apps/operator/server/service.ts';
import { deliveryAccess, operatorAccess } from '../../../../apps/operator/server/database/operator.repository.ts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createOperatorServer, type Host, type Sender } from '../../../../apps/operator/server/operator-panel.ts';
import { sessionDigest } from '../../../../apps/api/src/request-guard.ts';

const operatorEmail = 'operator@example.test';

async function signedOperator(actor: string) {
  const keys = await generateKeyPair('ES256');
  const subject = 'accounts.google.com:123456789012345';
  const email = operatorEmail;
  const audience = '/projects/819610010044/global/backendServices/123456';
  const config = { audience, operators: [{ subject, actor, email, user: 'principle_staging_operator_primary', password: '' }],
    observerPassword: '', database: '', instance: '', project: '', delivery: '', origin: '' };
  const sign = (sub: string, aud = audience, address = email) => new SignJWT({ email: address })
    .setProtectedHeader({ alg: 'ES256' }).setSubject(sub).setIssuedAt().setExpirationTime('5m')
    .setIssuer('https://cloud.google.com/iap').setAudience(aud).sign(keys.privateKey);
  const [assertion, ...deniedIdentities] = await Promise.all([
    sign(subject),
    sign('accounts.google.com:987654321098765'),
    sign(subject, 'other'),
    sign(subject, audience, 'other@example.test'),
  ]);
  const signed = { 'x-goog-iap-jwt-assertion': assertion };
  return { keys, subject, config, signed, deniedIdentities };
}

async function operatorFixture(db: Pool, operator: Pool, observer: Pool, actor: string) {
  const token = randomBytes(32).toString('base64url');
  const digest = sessionDigest(token)!;
  const { keys, subject, config, signed, deniedIdentities } = await signedOperator(actor);
  const withoutMfa = randomBytes(32).toString('base64url');
  const signals: string[] = [];
  const local = globalThis.fetch;
  const cookie = '__Host-operator=' + token;
  await db.query(`INSERT INTO firm_access.operator_sessions(digest,actor_id,mfa_at,expires_at)
    VALUES ($1,$2,now(),now()+interval '5 minutes')`, [digest, actor]);
  async function run<T>(send: Sender, action: (origin: string) => Promise<T>) {
    const host: Host = {
      origin: '', webRoot: process.env.OPERATOR_WEB_ROOT ?? fileURLToPath(new URL('../../../../apps/operator/web/dist/', import.meta.url)),
      resolve: (_digest, jwt) => principal(config, new Map([[subject, operatorAccess(operator)]]), jwt, async () => keys.publicKey),
      observer: deliveryAccess(observer), send,
      denied() { signals.push('denied'); },
      controlFailed() { signals.push('failed'); },
    };
    const server = createOperatorServer(host);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object', 'operator panel / bound listener');
      host.origin = 'http://127.0.0.1:' + address.port;
      return await action(host.origin);
    } finally {
      const closed = server[Symbol.asyncDispose]();
      server.closeAllConnections();
      await closed;
    }
  }
  const path = '/internal/api/onboarding';
  const submit = (id: string, send: Sender) => run(send, async origin => {
    const { rows } = await operator.query('SELECT approval FROM firm_access.operator_queue($1)', [digest]);
    const queue = await (await local(origin + path, { headers: { cookie, ...signed } })).json();
    const item = queue[rows.findIndex(row => row.approval === id)];
    if (!item) return null;
    const reply = await local(origin + path, { method: 'POST', headers: { cookie, ...signed, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ key: item.key, email: item.email, confirm: item.replacement ? 'replace' : 'issue',
        reason: 'initial_administrator_onboarding' }) });
    if (reply.status !== 200) return null;
    const receipt = await reply.json();
    return { ...receipt, expiresAt: new Date(receipt.expiresAt) };
  });
  return { run, submit, signals, token, digest, signed, deniedIdentities, withoutMfa };
}

async function observeInitial(observer: Pool, observation: { attempt: string; verdict: string }) {
  return (await observer.query('SELECT firm_access.observe_initial($1,$2) AS observed',
    [observation.attempt, observation.verdict])).rows[0].observed;
}

export { observeInitial, operatorEmail, operatorFixture };
