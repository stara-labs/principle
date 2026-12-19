import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Pool } from 'pg';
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

type Dispatch = Readonly<{ address: string; firm: string; invitation: string; attempt: string; expiresAt: Date }>;
type Observation = Readonly<{ attempt: string; verdict: 'accepted' | 'failed' }>;
type Sender = (dispatch: Dispatch, signal: AbortSignal) => Promise<Observation | null>;
type Receipt = Readonly<{ firm: string; reference: string; expiresAt: Date; status: 'unknown' | 'accepted' | 'failed' }>;

// An independent adapter may reconcile a durable, exact-attempt observation
// after restart. No operator or recipient input may supply that observation.
async function observeInitial(observer: Pool, evidence: Observation) {
  try {
    const { rows } = await observer.query('SELECT firm_access.observe_initial($1,$2) AS confirmed',
      [evidence.attempt, evidence.verdict]);
    return rows[0]?.confirmed === true;
  } catch {
    return false;
  }
}

// The operator pool must belong to the individual MFA-authenticated principal.
// A fresh autocommit statement seals the receipt before any external handoff.
async function dispatchConfirmed(operator: Pool, observer: Pool, send: Sender, approval: string,
  panel: { digest: Buffer; evidence: string; email: string; reason: string }): Promise<Receipt | null> {
  const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(approval) ? approval : null;
  try {
    const { rows: [row] } = await operator.query('SELECT * FROM firm_access.panel_issue($1,$2,$3,$4,$5)',
        [panel.digest, id, panel.evidence, panel.email, panel.reason]);
    if (!row) return null;
    const { reference, expires_at: expiresAt, status, attempt, address, firm, invitation } = row;
    if (!attempt) return { firm, reference, expiresAt, status };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 3000);
      });
      const evidence = await Promise.race([timeout, send({ address, firm, invitation, attempt, expiresAt }, controller.signal)]);
      if (evidence && evidence.attempt === attempt && await observeInitial(observer, evidence)) {
        return { firm, reference, expiresAt, status: evidence.verdict };
      }
    } catch {
      // Never echo sender diagnostics or infer failure after an ambiguous send.
    } finally {
      clearTimeout(timer);
    }
    return { firm, reference, expiresAt, status: 'unknown' };
  } catch {
    // A lost commit response must be retried with the same approval only.
    return null;
  }
}

type Host = {
  origin: string;
  webRoot: string;
  // The internal identity host owns the per-principal pool mapping.
  resolve(digest: Buffer, assertion?: string): Promise<Pool | null>;
  // Restricted diagnostics sink, never browser-controlled values.
  denied(): void;
  observer: Pool;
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
      const { rows } = await operator.query('SELECT *, clock_timestamp() AS sampled FROM firm_access.operator_queue($1)', [digest]);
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
        reference: row.reference, until: row.until_at, remaining: row.until_at.getTime() - row.sampled.getTime(),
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
