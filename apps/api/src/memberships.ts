import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { identifier } from './database/identifier.ts';
import { memberships, observeNotice, type Change, type Observation, type Operation } from './database/memberships.repository.ts';
import { type AccountReader, verifiedAccount } from './identity.ts';
import type { FirmEntitlement } from './features.ts';
import type { Handler, RegisterRoutes } from './server.ts';
import { credential } from './invitations.ts';
import { sessionDigest } from './request-guard.ts';

type Notice = Readonly<{ firm: string; reference: string; operation: Operation }>;
type Lifecycle = {
  manager: Pool;
  noticeObserver: Pool;
  notify: 'protected-staging-sink' | ((notice: Notice, signal: AbortSignal) => Promise<Observation>);
};
type LifecycleEvent = 'membership.denied' | 'membership.unavailable' | 'membership.changed' |
  'membership.replayed' | 'membership.cutoff' | 'membership.notice.accepted' |
  'membership.notice.failed' | 'membership.notice.unknown';
type EndIfCutOff = (digest: Buffer, response: ServerResponse) => Promise<boolean>;
type Command = Change & { token: string | null };

function validOperation(value: unknown): value is Operation {
  return value === 'suspend' || value === 'remove' || value === 'reactivate';
}

function validToken(role: Change['role'], token: unknown): token is string | null {
  return token === null || (role === 'administrator' && typeof token === 'string' && token.length > 0);
}

function parseChange(body: Record<string, unknown>): Command | null {
  if (!body || Object.keys(body).length !== 6) return null;
  const { operation, requestId, target, version, role, token } = body;
  if (!identifier(target) || !identifier(requestId) || !identifier(version)) return null;
  if (!validOperation(operation) || (role !== 'administrator' && role !== 'member')) return null;
  if (!validToken(role, token)) return null;
  return { operation, requestId, target, version, role, token };
}

async function readChange(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16384) return null;
      chunks.push(chunk);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return parseChange(JSON.parse(text));
  } catch {
    return null;
  }
}

function requestSession(request: IncomingMessage, origin: string, host: string) {
  const actor = request.headers['x-principle-member'];
  const digest = sessionDigest(credential(request));
  if (!digest || !identifier(actor) || request.method !== 'POST' || request.headers.origin !== origin ||
      request.headers.host !== host || request.headers['content-type'] !== 'application/json') return null;
  return { actor, digest };
}

async function notify(config: Lifecycle, notice: Notice): Promise<Observation> {
  const deadline = AbortSignal.timeout(3000);
  let result: Observation = 'unknown';
  try {
    const deliver = config.notify;
    if (deliver === 'protected-staging-sink') {
      const committed = await observeNotice(config.noticeObserver, notice.reference, 'accepted');
      return committed ? 'accepted' : 'unknown';
    }
    const answer = await Promise.race([
      Promise.resolve().then(() => deliver(Object.freeze(notice), deadline)).catch(() => null),
      new Promise<null>(resolve => deadline.addEventListener('abort', () => resolve(null), { once: true })),
    ]);
    if (answer === 'accepted' || answer === 'failed') result = answer;
    if (!await observeNotice(config.noticeObserver, notice.reference, result)) result = 'unknown';
  } catch {
    // Missing evidence remains unknown. Never replay a dispatch or undo
    // a committed cutoff because a notification was not acknowledged.
    result = 'unknown';
  }
  return result;
}

function memberLifecycle(config: Lifecycle, available: FirmEntitlement, origin: string, project: string,
  readAccount: AccountReader, signal: (event: LifecycleEvent) => void) {
  const repository = memberships(config.manager, available);
  const host = new URL(origin).host;
  function report(event: LifecycleEvent) {
    try { signal(event); } catch { /* Operational diagnostics never authorize changes. */ }
  }

  const endIfCutOff: EndIfCutOff = async (digest, response) => {
    if (!await repository.ended(digest)) return false;
    report('membership.cutoff');
    response.setHeader('Set-Cookie', '__Host-principle=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
    response.writeHead(410).end();
    return true;
  };

  async function changeMembership(digest: Buffer, actor: string, command: Command) {
    const proof = command.token ? await verifiedAccount(project, command.token, readAccount).catch(() => null) : null;
    const result = await repository.change(digest, actor, command, proof);
    if (!result) return null;
    report(result.outcome === 'changed' ? 'membership.changed' : 'membership.replayed');
    if (result.notification) {
      const observation = await notify(config, result.notification);
      report(`membership.notice.${observation}`);
    }
    return { outcome: result.outcome };
  }

  const handle: Handler = async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const reply = (status: number, body?: object) => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, { 'content-type': 'application/json' }).end(body && JSON.stringify(body));
    };
    const deny = (status = 403) => { report('membership.denied'); reply(status); };
    const session = requestSession(request, origin, host);
    if (!session) return deny();
    const { actor, digest } = session;
    try {
      if (request.url === '/api/admin/members') {
        const directory = await repository.directory(digest, actor);
        if (directory) return reply(200, directory);
        if (!await endIfCutOff(digest, response)) deny();
        return;
      }
      if (request.url !== '/api/admin/members/change') return deny();
      const command = await readChange(request);
      if (!command) return deny(400);
      const result = await changeMembership(digest, actor, command);
      if (result) return reply(200, result);
      if (!await endIfCutOff(digest, response)) deny(409);
    } catch {
      report('membership.unavailable');
      reply(503);
    }
  };

  const register: RegisterRoutes = routes => {
    routes.api('/api/admin/members', handle);
    routes.api('/api/admin/members/change', handle);
  };
  return { register, endIfCutOff };
}

export { memberLifecycle };
export type { EndIfCutOff, Lifecycle, LifecycleEvent, Notice };
