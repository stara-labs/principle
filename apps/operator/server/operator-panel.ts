import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Confirmation, DeliveryAccess, Dispatch, Observation, OperatorAccess } from './database/operator.repository.ts';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

const media = new Map([
  ['.js', 'text/javascript'], ['.css', 'text/css'], ['.woff2', 'font/woff2'],
]);

async function serve(response: ServerResponse, root: string, path: string) {
  const type = path === 'index.html' ? 'text/html' : media.get(extname(path));
  if (!type) return response.writeHead(404).end();
  const bytes = await readFile(join(root, path));
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length }).end(bytes);
}

type Sender = (dispatch: Dispatch, signal: AbortSignal) => Promise<Observation | null>;
type Receipt = Readonly<{ firm: string; reference: string; expiresAt: Date; status: 'unknown' | 'accepted' | 'failed' }>;

async function dispatchConfirmed(operator: OperatorAccess, observer: DeliveryAccess, send: Sender,
  approval: string, panel: Confirmation): Promise<Receipt | null> {
  try {
    const result = await operator.issue(approval, panel);
    if (!result) return null;
    const { dispatch, receipt } = result;
    if (!dispatch) return receipt;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 3000);
      });
      const evidence = await Promise.race([timeout, send(dispatch, controller.signal)]);
      if (evidence && evidence.attempt === dispatch.attempt && await observer.observe(evidence)) {
        return { ...receipt, status: evidence.verdict };
      }
    } catch {
      // Never echo sender diagnostics or infer failure after an ambiguous send.
    } finally {
      clearTimeout(timer);
    }
    return receipt;
  } catch {
    // A lost commit response must be retried with the same approval only.
    return null;
  }
}

type Host = {
  origin: string;
  webRoot: string;
  // The internal identity host owns the per-principal pool mapping.
  resolve(digest: Buffer, assertion?: string): Promise<OperatorAccess | null>;
  // Restricted diagnostics sink, never browser-controlled values.
  denied(): void;
  observer: DeliveryAccess;
  send: Sender;
};

type Reply = (status: number, body?: unknown) => void;
type QueueItem = Awaited<ReturnType<OperatorAccess['queue']>>[number];
type AuthorizedQueue = { operator: OperatorAccess; digest: Buffer; rows: QueueItem[] };
const onboardingReason = 'initial_administrator_onboarding';

function matchesHost(request: IncomingMessage, origin: string) {
  const site = new URL(origin);
  if (site.origin !== origin || request.headers.host !== site.host) return false;
  return site.protocol === 'https:' || (site.protocol === 'http:' && site.hostname === '127.0.0.1');
}

function route(method: string | undefined, path: string) {
  if (method === 'GET') {
    if (path === '/health/ready') return 'ready';
    if (/^\/assets\/[\w.-]+$/.test(path)) return 'asset';
    if (path === '/internal/onboarding') return 'page';
  }
  if (path === '/internal/api/onboarding') return 'api';
  return 'missing';
}

async function authorizedQueue(request: IncomingMessage, host: Host): Promise<AuthorizedQueue | null> {
  const prefix = '__Host-operator=';
  const cookies = request.headers.cookie?.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  if (cookies?.length !== 1) return null;
  const token = cookies[0].slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const digest = createHash('sha256').update(token).digest();
  const assertion = request.headers['x-goog-iap-jwt-assertion'];
  const operator = await host.resolve(digest, typeof assertion === 'string' ? assertion : undefined);
  if (!operator) return null;
  const rows = await operator.queue(digest);
  return { operator, digest, rows };
}

function fingerprint(row: QueueItem) {
  return createHash('sha256').update(JSON.stringify([
    row.approval, row.evidence, row.organization, row.recipient, row.email, row.replacement,
  ])).digest('hex');
}

// The client sees a selection key. Approval and evidence IDs remain server-side.
function publicItem(row: QueueItem) {
  return {
    key: fingerprint(row), organization: row.organization, recipient: row.recipient, email: row.email,
    replacement: row.replacement, firm: row.firm, expiry: row.expiry, delivery: row.delivery,
    reference: row.reference, until: row.until, remaining: row.remaining,
  };
}

function confirmedItem(rows: QueueItem[], body: Record<string, unknown> | null) {
  if (!body || Object.keys(body).length !== 4) return null;
  const row = rows.find(item => fingerprint(item) === body.key);
  if (!row || body.email !== row.email || body.reason !== onboardingReason) return null;
  if (body.confirm !== (row.replacement ? 'replace' : 'issue')) return null;
  return row;
}

async function issue(request: IncomingMessage, host: Host, queue: AuthorizedQueue, reply: Reply) {
  if (request.method !== 'POST' || request.headers.origin !== host.origin ||
      request.headers['content-type'] !== 'application/json') return reply(403);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    if ((size += part.length) > 2048) return reply(400);
    parts.push(part);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  const row = confirmedItem(queue.rows, body);
  if (!row) return reply(403);
  const receipt = await dispatchConfirmed(queue.operator, host.observer, host.send, row.approval,
    { digest: queue.digest, evidence: row.evidence, email: row.email, reason: onboardingReason });
  if (!receipt) return reply(409);
  reply(200, receipt);
}

// Separate origin and listener. No serving CLI, customer routes or session issuer.
function createOperatorServer(host: Host) {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const reply: Reply = (status, body) => {
      if (status === 403) {
        try { host.denied(); } catch { /* The denial still stands. */ }
      }
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body && JSON.stringify(body));
    };
    try {
      if (!matchesHost(request, host.origin)) return reply(403);
      const path = request.url ?? '';
      const target = route(request.method, path);
      if (target === 'ready') return reply(204);
      if (target === 'asset') {
        await serve(response, host.webRoot, path);
        return;
      }
      if (target === 'missing') return reply(404);

      // Even the HTML page requires a fresh queue read under the named login.
      const queue = await authorizedQueue(request, host);
      if (!queue) return reply(403);
      if (target === 'page') {
        await serve(response, host.webRoot, 'index.html');
        return;
      }
      if (request.method === 'GET') return reply(200, queue.rows.map(publicItem));
      await issue(request, host, queue, reply);
    } catch {
      if (!response.headersSent) reply(403);
    }
  });
}

export { createOperatorServer };
export type { Dispatch, Sender, Host };
