import type { Pool } from 'pg';
import type { ActivationHandler } from './initial-activation.ts';
import { credential } from './invitations.ts';
import { continueSession, sessionDigest, sessionTime } from './request-guard.ts';

type Signal = (event: 'entry.denied' | 'entry.unavailable' | 'session.ended') => void;

// Only the disposable composition supplies this restricted database principal.
function organization(origin: string, pool: Pool, signal: Signal): ActivationHandler {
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
        const { rows: [row] } = await pool.query('SELECT * FROM firm_access.organization_entry($1)', [digest]);
        if (!row?.label || row.actor_role !== 'administrator') return deny();
        return reply(200, { name: row.label, role: row.actor_role, member: row.member, firm: row.firm });
      }
      const member = request.headers['x-principle-member'];
      if (member !== undefined && (typeof member !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(member))) return deny();
      if (request.url === '/api/organization/logout') {
        const result = await pool.query('SELECT firm_access.end_session($1,$2) AS ended', [digest, member]);
        if (!result.rows[0]?.ended) return deny();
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
