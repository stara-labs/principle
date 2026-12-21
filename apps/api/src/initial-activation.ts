import type { Handler, RegisterRoutes } from './server.ts';
import type { FirmEntitlement } from './features.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { identifier } from './database/identifier.ts';
import { activationAccess } from './database/activation.repository.ts';
import { activateFirstAdmin, activateStaff, returnSession, verifyFirstAdmin, verifyStaff, type AccountReader } from './identity.ts';

type ActivationEvent = 'activation.verified' | 'activation.unconfirmed' | 'activation.committed'
  | 'staff.verified' | 'staff.unconfirmed' | 'staff.committed' | 'return.unconfirmed' | 'return.committed';
type Signal = (event: ActivationEvent) => void;

type Flow = 'return' | 'staff' | 'activation';
type Result = { session?: { sessionToken: string } | null; label?: string };

function validDisplayName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value === value.trim() &&
    value.isWellFormed() && value.length <= 128 && !/\p{Cc}/u.test(value);
}

async function readPayload(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if ((length += chunk.length) > 16384) return null;
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

async function proof(request: IncomingMessage, flow: Flow) {
  const body = await readPayload(request);
  if (typeof body?.token !== 'string' || !body.token) return null;
  const token = String(body.token);
  if (flow === 'return') {
    if (Object.keys(body).length !== 1) return null;
    return { token, firm: '', invitation: '', displayName: '' };
  }
  const acceptingStaff = request.url === '/api/staff/activation';
  if (Object.keys(body).length !== (acceptingStaff ? 4 : 3) ||
      !identifier(body.firm) || !identifier(body.invitation)) return null;
  const { firm, invitation, displayName } = body;
  if (!acceptingStaff) return { token, firm, invitation, displayName: '' };
  if (!validDisplayName(displayName)) return null;
  return { token, firm, invitation, displayName };
}

function permittedRequest(request: IncomingMessage, site: URL) {
  return request.method === 'POST' && request.headers.origin === site.origin && request.headers.host === site.host &&
    request.headers['content-type'] === 'application/json' &&
    !request.headers.cookie?.split(';').some(value => value.trim().startsWith('__Host-principle='));
}

function activationFlow(url: string | undefined): Flow {
  if (url === '/api/initial/sign-in') return 'return';
  if (url === '/api/staff/verification' || url === '/api/staff/activation') return 'staff';
  return 'activation';
}

async function resolveActivation(request: IncomingMessage, flow: Flow, verifier: Pool, account: AccountReader,
  project: string | undefined, memberEntry?: FirmEntitlement): Promise<Result> {
  const input = await proof(request, flow);
  if (!input) return {};
  const { firm, invitation, token, displayName } = input;
  if (flow === 'return') {
    if (!project) return {};
    return { session: await returnSession(verifier, project, token, account, memberEntry) };
  }
  if (flow === 'staff') {
    if (!memberEntry) return {};
    if (request.url === '/api/staff/activation') {
      return { session: await activateStaff(verifier, firm, invitation, token, account, displayName, memberEntry) };
    }
    return { label: await verifyStaff(verifier, firm, invitation, token, account, memberEntry) };
  }
  const verified = await verifyFirstAdmin(verifier, firm, invitation, token, account);
  if (!verified) return {};
  const label = await activationAccess(verifier).label(verified.organizationId, verified.invitationId);
  if (request.url === '/api/initial/verification') return { label };
  if (request.url !== '/api/initial/activation' || !label) return {};
  // Recheck account standing after label resolution, then take the database locks.
  return { session: await activateFirstAdmin(verifier, firm, invitation, token, account) };
}

function recordOutcome(signal: Signal, flow: Flow, { session, label }: Result) {
  try {
    if (flow === 'return') signal(session ? 'return.committed' : 'return.unconfirmed');
    else if (label) signal(`${flow}.verified`);
    else signal(session ? `${flow}.committed` : `${flow}.unconfirmed`);
  } catch {
    // Diagnostics must not change a committed result.
  }
}

function replyToActivation(response: ServerResponse, { label, session }: Result) {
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
}

// Only composed by an authenticated identity host. No route in the serving CLI.
// The protected activation transaction owns the durable success receipt.
function initialActivation(origin: string, verifier: Pool, account: AccountReader, signal: Signal,
  browserKey?: string, project?: string, memberEntry?: FirmEntitlement): Handler {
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
    const flow = activationFlow(request.url);
    if (flow === 'staff' && !memberEntry) return void response.writeHead(404).end();
    let result: Result = {};
    try {
      if (permittedRequest(request, site)) {
        result = await resolveActivation(request, flow, verifier, account, project, memberEntry);
      }
    } catch {
      // Neither a transport failure nor an unreadable proof authorizes a retry.
    }
    recordOutcome(signal, flow, result);
    replyToActivation(response, result);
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

function memberRoutes(activate: Handler, home: Handler): RegisterRoutes {
  return routes => {
    routes.page('/join');
    routes.api('/api/staff/verification', activate);
    routes.api('/api/staff/activation', activate);
    routes.api('/api/organization/profile', home);
  };
}

export { initialActivation, activationRoutes, memberRoutes };
export type { ActivationEvent };
