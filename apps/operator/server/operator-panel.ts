import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Confirmation, DeliveryAccess, Dispatch, Observation, OperatorAccess } from './database/operator.repository.ts';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import type { ServerResponse } from 'node:http';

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

// Separate origin and listener. No serving CLI, customer routes or session issuer.
function createOperatorServer(host: Host) {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (status: number, body?: unknown) => {
      if (status === 403) {
        try { host.denied(); } catch { /* The denial still stands. */ }
      }
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body && JSON.stringify(body));
    };
    try {
      const site = new URL(host.origin);
      if (site.origin !== host.origin || request.headers.host !== site.host ||
          !(site.protocol === 'https:' || (site.protocol === 'http:' && site.hostname === '127.0.0.1'))) return reply(403);
      const path = request.url ?? '';
      if (path === '/health/ready' && request.method === 'GET') return reply(204);
      const get = request.method === 'GET';
      if (get && /^\/assets\/[\w.-]+$/.test(path)) {
        await serve(response, host.webRoot, path);
        return;
      }
      const page = get && path === '/internal/onboarding';
      if (!page && path !== '/internal/api/onboarding') return reply(404);
      const cookies = request.headers.cookie?.split(';').map(c => c.trim()).filter(c => c.startsWith('__Host-operator='));
      const token = cookies?.length === 1 ? cookies[0].slice('__Host-operator='.length) : '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return reply(403);
      const digest = createHash('sha256').update(token).digest();
      const assertion = request.headers['x-goog-iap-jwt-assertion'];
      const operator = await host.resolve(digest, typeof assertion === 'string' ? assertion : undefined);
      if (!operator) return reply(403);
      const rows = await operator.queue(digest);
      if (page) {
        await serve(response, host.webRoot, 'index.html');
        return;
      }
      const fingerprint = (row: typeof rows[number]) => createHash('sha256').update(JSON.stringify([
        row.approval, row.evidence, row.organization, row.recipient, row.email, row.replacement,
      ])).digest('hex');
      if (get) return reply(200, rows.map(row => ({
        key: fingerprint(row), organization: row.organization, recipient: row.recipient, email: row.email,
        replacement: row.replacement, firm: row.firm, expiry: row.expiry, delivery: row.delivery,
        reference: row.reference, until: row.until, remaining: row.remaining,
      })));
      if (request.method !== 'POST' || request.headers.origin !== host.origin ||
          request.headers['content-type'] !== 'application/json') return reply(403);
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of request) {
        if ((size += part.length) > 2048) return reply(400);
        parts.push(part);
      }
      const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
      const row = rows.find(item => fingerprint(item) === body?.key);
      if (!row || Object.keys(body).length !== 4 || body.email !== row.email ||
          body.reason !== 'initial_administrator_onboarding' || body.confirm !== (row.replacement ? 'replace' : 'issue')) return reply(403);
      const result = await dispatchConfirmed(operator, host.observer, host.send, row.approval,
        { digest, evidence: row.evidence, email: row.email, reason: body.reason });
      reply(result ? 200 : 409, result ?? undefined);
    } catch {
      if (!response.headersSent) reply(403);
    }
  });
}

export { createOperatorServer };
export type { Dispatch, Sender, Host };
