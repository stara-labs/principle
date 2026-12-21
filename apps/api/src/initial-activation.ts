import type { Handler, RegisterRoutes } from './server.ts';
import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { identifier } from './database/identifier.ts';
import { activationAccess } from './database/activation.repository.ts';
import { activateFirstAdmin, returnSession, verifyFirstAdmin, type AccountReader } from './identity.ts';

type ActivationEvent = 'activation.verified' | 'activation.unconfirmed' | 'activation.committed' | 'return.unconfirmed' | 'return.committed';
type Signal = (event: ActivationEvent) => void;
type Result = { label?: string; session?: { sessionToken: string } | null };

function permittedRequest(request: IncomingMessage, site: URL) {
  return request.method === 'POST' && request.headers.origin === site.origin && request.headers.host === site.host &&
    request.headers['content-type'] === 'application/json' &&
    !request.headers.cookie?.split(';').some(value => value.trim().startsWith('__Host-principle='));
}

async function proof(request: IncomingMessage, returning: boolean) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if ((length += chunk.length) > 16384) return null;
    chunks.push(chunk);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (typeof body?.token !== 'string' || !body.token) return null;
  const token = String(body.token);
  if (returning) {
    if (Object.keys(body).length !== 1) return null;
    return { token, firm: '', invitation: '' };
  }
  if (Object.keys(body).length !== 3 || !identifier(body.firm) || !identifier(body.invitation)) return null;
  return { token, firm: body.firm, invitation: body.invitation };
}

async function resolveProof(request: IncomingMessage, returning: boolean, verifier: Pool,
  account: AccountReader, project?: string): Promise<Result> {
  const input = await proof(request, returning);
  if (!input) return {};
  const { firm, invitation, token } = input;
  if (returning) {
    if (!project) return {};
    return { session: await returnSession(verifier, project, token, account) };
  }

  const verified = await verifyFirstAdmin(verifier, firm, invitation, token, account);
  if (!verified) return {};
  const label = await activationAccess(verifier).label(verified.organizationId, verified.invitationId);
  if (request.url === '/api/initial/verification') return { label };
  if (request.url !== '/api/initial/activation' || !label) return {};
  // Recheck account standing after label resolution, then take the database locks.
  return { session: await activateFirstAdmin(verifier, firm, invitation, token, account) };
}

function recordOutcome(signal: Signal, returning: boolean, { label, session }: Result) {
  try {
    if (returning) signal(session ? 'return.committed' : 'return.unconfirmed');
    else if (label) signal('activation.verified');
    else signal(session ? 'activation.committed' : 'activation.unconfirmed');
  } catch {
    // Diagnostics must not change a committed result.
  }
}

// Only composed by an authenticated identity host. No route in the serving CLI.
// The protected activation transaction owns the durable success receipt.
function initialActivation(origin: string, verifier: Pool, account: AccountReader, signal: Signal, browserKey?: string, project?: string): Handler {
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
    let result: Result = {};
    try {
      if (permittedRequest(request, site)) {
        result = await resolveProof(request, returning, verifier, account, project);
      }
    } catch {
      // Neither a transport failure nor an unreadable proof authorizes a retry.
    }
    recordOutcome(signal, returning, result);
    if (response.destroyed || response.writableEnded) return;
    const { label, session } = result;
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

function activationRoutes(activate: Handler): RegisterRoutes {
  return routes => {
    routes.api('/api/initial/sign-in', activate);
    routes.api('/api/initial/provider', activate);
    routes.api('/api/initial/activation', activate);
    routes.api('/api/initial/verification', activate);
    routes.page('/activate');
    routes.page('/sign-in');
  };
}

export { initialActivation, activationRoutes };
export type { ActivationEvent };
