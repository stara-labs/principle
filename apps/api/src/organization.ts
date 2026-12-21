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

async function clockResponse(pool: Pool, token: string | undefined, member: string, url?: string) {
  let time;
  if (url === '/api/organization/time') time = await sessionTime(pool, token, member);
  else if (url === '/api/organization/continue') time = await continueSession(pool, token, member);
  else return null;

  // A null result may represent an outage. Do not infer confirmed expiry.
  return time ? { status: 200, time } : { status: 503 };
}

// Only the disposable composition supplies this restricted database principal.
function organization(origin: string, pool: Pool, signal: Signal, features: Features): Handler {
  const access = organizationAccess(pool, features.memberEntry);
  const site = new URL(origin);
  if (site.origin !== origin || (site.protocol !== 'https:' && origin !== 'http://127.0.0.1:' + site.port)) {
    throw new Error('Invalid organization origin');
  }

  // Logout may retire a credential before a membership is known. If the
  // caller supplied one, require it to be well-formed and bound by the DB.
  async function endSession(request: IncomingMessage, digest: Buffer) {
    const member = request.headers['x-principle-member'];
    if (member !== undefined && !identifier(member)) return false;
    return access.logout(digest, member);
  }

  async function scopedResponse(request: IncomingMessage, token: string | undefined, digest: Buffer) {
    const member = request.headers['x-principle-member'];
    if (!identifier(member)) return null;
    if (features.memberEntry && request.url === '/api/organization/profile') {
      const profile = await access.profile(digest, member);
      return profile ? { status: 200, result: profile } : null;
    }
    const clock = await clockResponse(pool, token, member, request.url);
    return clock && { status: clock.status, result: clock.time };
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
      if (request.url === '/api/organization/logout') {
        if (!await endSession(request, digest)) return deny();
        report('session.ended');
        response.setHeader('Set-Cookie', '__Host-principle=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
        return reply(204);
      }
      const scoped = await scopedResponse(request, token, digest);
      if (!scoped) return deny();
      return reply(scoped.status, scoped.result);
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
