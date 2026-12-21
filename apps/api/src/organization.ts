import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { identifier } from './database/identifier.ts';
import { organizationAccess } from './database/organization.repository.ts';
import type { Handler, RegisterRoutes } from './server.ts';
import { entryCapabilities, type Features } from './features.ts';
import { credential } from './invitations.ts';
import { continueSession, sessionDigest, sessionTime } from './request-guard.ts';

type OrganizationEvent = 'entry.denied' | 'entry.unavailable' | 'session.ended';
type Signal = (event: OrganizationEvent) => void;

function permittedRequest(request: IncomingMessage, site: URL) {
  return request.method === 'POST' && request.headers.origin === site.origin &&
    request.headers.host === site.host && request.headers['content-type'] === 'application/json';
}

// A missing cookie makes repeated logout harmless. A malformed cookie still needs denial.
function alreadySignedOut(request: IncomingMessage) {
  return request.url === '/api/organization/logout' &&
    !request.headers.cookie?.split(';').some(pair => pair.split('=', 1)[0].trim() === '__Host-principle');
}

async function clockResponse(pool: Pool, token: string | undefined, member: string | undefined, url?: string) {
  if (!member) return null;
  let time;
  if (url === '/api/organization/time') time = await sessionTime(pool, token, member);
  else if (url === '/api/organization/continue') time = await continueSession(pool, token, member);
  else return null;

  // A null result may represent an outage. Do not infer confirmed expiry.
  return time ? { status: 200, time } : { status: 503 };
}

// Only the disposable composition supplies this restricted database principal.
function organization(origin: string, pool: Pool, signal: Signal, features: Features): Handler {
  const access = organizationAccess(pool);
  const site = new URL(origin);
  if (site.origin !== origin || (site.protocol !== 'https:' && origin !== 'http://127.0.0.1:' + site.port)) {
    throw new Error('Invalid organization origin');
  }
  return async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const reply = (status: number, result?: object) => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, { 'content-type': 'application/json' }).end(result && JSON.stringify(result));
    };
    const report = (event: OrganizationEvent) => {
      try { signal(event); } catch { /* Diagnostics cannot change the result. */ }
    };
    const deny = () => { report('entry.denied'); reply(403); };
    const token = credential(request);
    const digest = sessionDigest(token);
    if (!permittedRequest(request, site)) return deny();
    if (!digest) {
      if (alreadySignedOut(request)) return reply(204);
      return deny();
    }
    try {
      if (request.url === '/api/organization/entry') {
        const entry = await access.enter(digest);
        if (!entry) return deny();
        return reply(200, { ...entry, capabilities: entryCapabilities(features, entry) });
      }
      const member = request.headers['x-principle-member'];
      if (member !== undefined && !identifier(member)) return deny();
      if (request.url === '/api/organization/logout') {
        if (!await access.logout(digest, member)) return deny();
        report('session.ended');
        response.setHeader('Set-Cookie', '__Host-principle=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
        return reply(204);
      }
      const clock = await clockResponse(pool, token, member, request.url);
      if (!clock) return deny();
      return reply(clock.status, clock.time);
    } catch {
      report('entry.unavailable');
      reply(503);
    }
  };
}

function organizationRoutes(handle: Handler): RegisterRoutes {
  return routes => {
    routes.page('/organization');
    routes.api('/api/organization/entry', handle);
    routes.api('/api/organization/logout', handle);
    routes.api('/api/organization/time', handle);
    routes.api('/api/organization/continue', handle);
  };
}

export { organization, organizationRoutes };
export type { OrganizationEvent };
