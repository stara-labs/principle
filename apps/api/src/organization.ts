import type { Pool } from 'pg';
import { identifier } from './database/identifier.ts';
import { organizationAccess } from './database/organization.repository.ts';
import type { ActivationHandler } from './initial-activation.ts';
import { credential } from './invitations.ts';
import { continueSession, sessionDigest, sessionTime } from './request-guard.ts';

type Signal = (event: 'entry.denied' | 'entry.unavailable' | 'session.ended') => void;

// Only the disposable composition supplies this restricted database principal.
function organization(origin: string, pool: Pool, signal: Signal): ActivationHandler {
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
    const report = (event: Parameters<Signal>[0]) => {
      try { signal(event); } catch { /* Diagnostics cannot change the result. */ }
    };
    const deny = () => { report('entry.denied'); reply(403); };
    const token = credential(request);
    const digest = sessionDigest(token);
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        request.headers.host !== site.host || request.headers['content-type'] !== 'application/json') return deny();
    if (!digest) {
      if (request.url === '/api/organization/logout' &&
          !request.headers.cookie?.split(';').some(pair => pair.split('=', 1)[0].trim() === '__Host-principle')) return reply(204);
      return deny();
    }
    try {
      if (request.url === '/api/organization/entry') {
        const entry = await access.enter(digest);
        if (!entry) return deny();
        return reply(200, entry);
      }
      const member = request.headers['x-principle-member'];
      if (member !== undefined && !identifier(member)) return deny();
      if (request.url === '/api/organization/logout') {
        if (!await access.logout(digest, member)) return deny();
        report('session.ended');
        response.setHeader('Set-Cookie', '__Host-principle=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
        return reply(204);
      }
      if (!member) return deny();
      if (request.url === '/api/organization/time' || request.url === '/api/organization/continue') {
        const write = request.url === '/api/organization/continue';
        const time = await (write ? continueSession : sessionTime)(pool, token, member);
        // A null result may represent an outage. Do not infer confirmed expiry.
        return time ? reply(200, time) : reply(503);
      }
      deny();
    } catch {
      report('entry.unavailable');
      reply(503);
    }
  };
}

export { organization };
