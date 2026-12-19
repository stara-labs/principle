import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { sessionDigest } from '../private/request-guard.ts';
import {
  cancelStaffInvitation, correctStaffInvitation, issueStaffInvitation,
  reconcileStaffSend, resendStaffInvitation,
} from '../private/staff-issue.ts';

type Invitations = {
  origin: string;
  issuer: Pool;
  observer: Pool;
  send: Parameters<typeof issueStaffInvitation>[2];
};

function credential(request: IncomingMessage) {
  const cookies = request.headers.cookie?.split(';').map(pair => pair.trim())
    .filter(pair => pair.startsWith('__Host-principle='));
  return cookies?.length === 1 ? cookies[0].slice('__Host-principle='.length) : undefined;
}

async function pending(issuer: Pool, token: unknown) {
  const { rows } = await issuer.query('SELECT * FROM firm_access.pending_staff($1)', [sessionDigest(token)]);
  return rows.length ? { firm: rows[0].firm, offers: rows.filter(row => row.reference) } : null;
}

async function readCommand(request: IncomingMessage) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if ((length += chunk.length) > 2048) return null;
    parts.push(chunk);
  }
  try {
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const fields = ['operation', 'firm', 'requestId'];
    if (input.operation !== 'issue') fields.push('reference');
    if (['issue', 'correct'].includes(input.operation)) fields.push('email');
    return Object.keys(input).length === fields.length && fields.every(key => typeof input[key] === 'string')
      ? input : null;
  } catch {
    return null;
  }
}

async function invitations(request: IncomingMessage, response: ServerResponse,
  deps: Invitations, render?: () => Promise<boolean>) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const reply = (status: number, body: object = {}) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const token = credential(request);
  const { issuer, observer, send, origin } = deps;
  try {
    if (!sessionDigest(token)) return reply(403);
    if (request.method === 'GET') {
      const list = await pending(issuer, token);
      if (!list) return reply(403);
      if (render) {
        if (!await render()) reply(404);
        return;
      }
      return reply(200, { firm: list.firm, offers: list.offers.map(row => ({
        reference: row.reference, email: row.email, expiresAt: row.expires_at, delivery: row.delivery,
      })) });
    }
    if (render || request.method !== 'POST' || !origin || origin === 'null'
      || request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') return reply(403);
    const command = await readCommand(request);
    if (!command) return reply(400);
    const { operation, firm, requestId, reference, email } = command;
    const args = [issuer, observer, send, token, firm, requestId] as const;
    let result;
    switch (operation) {
      case 'issue': result = await issueStaffInvitation(...args, email); break;
      case 'correct': result = await correctStaffInvitation(...args, reference, email); break;
      case 'resend': result = await resendStaffInvitation(...args, reference); break;
      case 'cancel': result = await cancelStaffInvitation(issuer, token, firm, requestId, reference); break;
      case 'check': {
        const { rows: [offer] } = await issuer.query(
          'SELECT * FROM firm_access.pending_staff($1,$2,$3)',
          [sessionDigest(token), firm.includes('\0') ? '' : firm, reference.includes('\0') ? '' : reference]);
        if (!offer) return reply(409);
        result = offer.delivery !== 'unknown' || await reconcileStaffSend(observer, offer.firm, offer.recovery);
        break;
      }
      default: return reply(400);
    }
    // Always reload authorized state. Never expose internal receipts or a
    // possibly stale historical delivery result from an idempotent replay.
    if (!result) return reply(409);
    reply(200, { reference: result === true ? reference : result.reference });
  } catch {
    reply(503);
  }
}

export { invitations };
export type { Invitations };
