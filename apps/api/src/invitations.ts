import type { FirmEntitlement } from './features.ts';
import type { EndIfCutOff } from './memberships.ts';
import type { RegisterRoutes } from './server.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { recordInvitationDenial, staffIssuer } from './database/staff-invitations.repository.ts';
import { sessionDigest } from './request-guard.ts';
import {
  cancelStaffInvitation, correctStaffInvitation, issueStaffInvitation,
  reconcileStaffSend, resendStaffInvitation, type SyntheticSender,
} from './staff-issue.ts';

type Invitations = {
  origin: string;
  issuer: Pool;
  observer: Pool;
  send: SyntheticSender;
  permittedAddress?: (email: string) => boolean;
  memberEntry?: FirmEntitlement;
  endIfCutOff?: EndIfCutOff;
};

function credential(request: IncomingMessage) {
  const cookies = request.headers.cookie?.split(';').map(pair => pair.trim())
    .filter(pair => pair.startsWith('__Host-principle='));
  return cookies?.length === 1 ? cookies[0].slice('__Host-principle='.length) : undefined;
}

type Command = { firm: string; requestId: string } & (
  | { operation: 'issue'; email: string }
  | { operation: 'correct'; reference: string; email: string }
  | { operation: 'resend' | 'check' | 'cancel'; reference: string }
);

async function readCommand(request: IncomingMessage): Promise<Command | null> {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if ((length += chunk.length) > 2048) return null;
    parts.push(chunk);
  }
  try {
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    if (!['issue', 'correct', 'resend', 'check', 'cancel'].includes(input.operation)) return null;
    const fields = ['operation', 'firm', 'requestId'];
    if (input.operation !== 'issue') fields.push('reference');
    if (['issue', 'correct'].includes(input.operation)) fields.push('email');
    return Object.keys(input).length === fields.length && fields.every(key => typeof input[key] === 'string')
      ? input : null;
  } catch {
    return null;
  }
}

function permittedWrite(request: IncomingMessage, origin: string) {
  return request.method === 'POST' && !!origin && origin !== 'null' &&
    request.headers.origin === origin && request.headers['content-type'] === 'application/json';
}

// An uncertain delivery receipt does not imply a loss of membership.
const unconfirmedDelivery = Symbol('unconfirmed delivery');

async function checkDelivery(deps: Invitations, digest: Buffer, firm: string, reference: string) {
  const offer = await staffIssuer(deps.issuer).check(digest, firm, reference);
  if (!offer) return null;
  if (offer.delivery === 'unknown') {
    const reconciled = await reconcileStaffSend(deps.observer, offer.firm, offer.recovery);
    if (reconciled?.reference !== reference) return unconfirmedDelivery;
  }
  return reference;
}

// Only an included firm may receive a join link. Dispatch also verifies
// the destination from the committed record before building that link.
function senderForFirm({ origin, memberEntry, send }: Invitations, firm: string) {
  if (!memberEntry?.includes(firm.toLowerCase())) return send;
  return { origin, send, rollout: memberEntry };
}

function permittedTarget(deps: Invitations, available: FirmEntitlement, command: Command) {
  if (!available.includes(command.firm.toLowerCase())) return false;
  return !('email' in command) || deps.permittedAddress?.(command.email) !== false;
}

async function executeCommand(deps: Invitations, available: FirmEntitlement,
  token: string | undefined, digest: Buffer, command: Command) {
  const { issuer, observer } = deps;
  const { firm, requestId } = command;
  // The requested firm can only narrow access. SQL independently matches the
  // exact firm to the session under lock, including on a replay.
  if (!permittedTarget(deps, available, command)) {
    // Match each operation's existing response to database unavailability.
    if (command.operation === 'check') await recordInvitationDenial(issuer, digest, 'check');
    else await recordInvitationDenial(issuer, digest, command.operation).catch(() => null);
    return null;
  }
  const sender = senderForFirm(deps, firm);
  const args = [issuer, observer, sender, token, firm, requestId] as const;
  switch (command.operation) {
    case 'issue':
      return (await issueStaffInvitation(...args, command.email))?.reference;
    case 'correct':
      return (await correctStaffInvitation(...args, command.reference, command.email))?.reference;
    case 'resend':
      return (await resendStaffInvitation(...args, command.reference))?.reference;
    case 'cancel': {
      const cancelled = await cancelStaffInvitation(issuer, token, firm, requestId, command.reference);
      return cancelled ? command.reference : null;
    }
    case 'check':
      return checkDelivery(deps, digest, firm, command.reference);
  }
}

async function authorizedList(issuer: Pool, digest: Buffer, available: FirmEntitlement) {
  const list = await staffIssuer(issuer).list(digest, available.scope);
  return list && available.includes(list.firm) ? list : null;
}

async function invitations(request: IncomingMessage, response: ServerResponse,
  deps: Invitations, available: FirmEntitlement, render?: () => Promise<boolean>) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const reply = (status: number, body: object = {}) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const token = credential(request);
  const { issuer, origin } = deps;
  try {
    const digest = sessionDigest(token);
    if (!digest) return reply(403);
    // Preserve ordinary denials and conflicts unless membership loss is confirmed.
    const reject = async (status: 403 | 409) => {
      if (!await deps.endIfCutOff?.(digest, response)) reply(status);
    };
    if (request.method === 'GET') {
      const list = await authorizedList(issuer, digest, available);
      if (!list) return await reject(403);
      if (render) {
        if (!await render()) reply(404);
        return;
      }
      return reply(200, list);
    }
    if (render || !permittedWrite(request, origin)) return reply(403);
    const command = await readCommand(request);
    if (!command) return reply(400);
    const reference = await executeCommand(deps, available, token, digest, command);
    // Always reload authorized state. Never expose internal receipts or a
    // possibly stale historical delivery result from an idempotent replay.
    if (reference === unconfirmedDelivery) return reply(409);
    if (!reference) return await reject(409);
    reply(200, { reference });
  } catch {
    reply(503);
  }
}

function invitationRoutes(deps: Invitations, available: FirmEntitlement, mode: 'embedded' | 'standalone' = 'embedded'): RegisterRoutes {
  return routes => {
    routes.api('/api/admin/invitations', (request, response) =>
      invitations(request, response, deps, available));
    if (mode === 'standalone') {
      routes.page('/admin/invitations', (request, response, render) =>
        invitations(request, response, deps, available, render));
    }
  };
}

export { credential, invitationRoutes };
export type { Invitations };
