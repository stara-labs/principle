import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { activateFirstAdmin, returnSession, verifyFirstAdmin, type AccountReader } from './identity.ts';

type ActivationHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
type Signal = (event: 'activation.verified' | 'activation.unconfirmed' | 'activation.committed' | 'return.unconfirmed' | 'return.committed') => void;
const identifier = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function proof(request: IncomingMessage, returning: boolean) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if ((length += chunk.length) > 16384) return null;
    chunks.push(chunk);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (returning) {
    if (typeof body?.token !== 'string' || !body.token || Object.keys(body).length !== 1) return null;
    return { token: String(body.token), firm: '', invitation: '' };
  }
  if (!body || Object.keys(body).length !== 3 || typeof body.token !== 'string' || !body.token ||
      typeof body.firm !== 'string' || !identifier.test(body.firm) ||
      typeof body.invitation !== 'string' || !identifier.test(body.invitation)) return null;
  return { token: body.token, firm: body.firm, invitation: body.invitation };
}

// Only composed by an authenticated identity host. No route in the serving CLI.
// The protected activation transaction owns the durable success receipt.
function initialActivation(origin: string, verifier: Pool, account: AccountReader, signal: Signal, browserKey?: string, project?: string): ActivationHandler {
  const site = new URL(origin);
  if (site.origin !== origin || (site.protocol !== 'https:' && !(site.protocol === 'http:' && site.hostname === '127.0.0.1'))) {
    throw new Error('Invalid activation origin');
  }
  return async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (request.url === '/api/initial/provider') {
      if (request.method !== 'GET' || request.headers.host !== site.host || !browserKey) return void response.writeHead(404).end();
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ key: browserKey }));
      return;
    }
    const returning = request.url === '/api/initial/sign-in';
    let session = null;
    let label: string | undefined;
    try {
      if (request.method === 'POST' && request.headers.origin === origin && request.headers.host === site.host
          && request.headers['content-type'] === 'application/json'
          && !request.headers.cookie?.split(';').some(value => value.trim().startsWith('__Host-principle='))) {
        const input = await proof(request, returning);
        if (input && returning && project) {
          session = await returnSession(verifier, project, input.token, account);
        } else if (input && !returning) {
          const verified = await verifyFirstAdmin(verifier, input.firm, input.invitation, input.token, account);
          if (verified) {
            const result = await verifier.query('SELECT firm_access.initial_label($1,$2) AS label',
              [verified.organizationId, verified.invitationId]);
            if (request.url === '/api/initial/verification') {
              label = result.rows[0]?.label;
            } else if (request.url === '/api/initial/activation' && result.rows[0]?.label) {
              // Recheck account standing after label resolution, then take the database locks.
              session = await activateFirstAdmin(verifier, input.firm, input.invitation, input.token, account);
            }
          }
        }
      }
    } catch {
      // Neither a transport failure nor an unreadable proof authorizes a retry.
    }
    try {
      signal(returning ? (session ? 'return.committed' : 'return.unconfirmed') : label ? 'activation.verified' : session ? 'activation.committed' : 'activation.unconfirmed');
    } catch {
      // Diagnostics must not change a committed result.
    }
    if (response.destroyed || response.writableEnded) return;
    if (label) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: label }));
      return;
    }
    if (!session) {
      response.writeHead(403).end();
      return;
    }
    response.setHeader('Set-Cookie', '__Host-principle=' + session.sessionToken + '; Path=/; Secure; HttpOnly; SameSite=Strict');
    response.writeHead(204).end();
  };
}

export { initialActivation };
export type { ActivationHandler };
