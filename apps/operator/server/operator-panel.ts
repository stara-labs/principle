import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  featureName, uuid, type Confirmation, type DeliveryAccess, type Dispatch, type FeatureChange,
  type Observation, type OperatorAccess,
} from './database/operator.repository.ts';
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

async function dispatchConfirmed(operator: OperatorAccess, host: Host,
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
      const evidence = await Promise.race([timeout, host.send(dispatch, controller.signal)]);
      if (evidence && evidence.attempt === dispatch.attempt && await host.observer.observe(evidence)) {
        if (evidence.verdict === 'failed') signalFailure(host.controlFailed);
        return { ...receipt, status: evidence.verdict };
      }
    } catch {
      // Never echo sender diagnostics or infer failure after an ambiguous send.
    } finally {
      clearTimeout(timer);
    }
    signalFailure(host.controlFailed);
    return receipt;
  } catch {
    // A lost commit response and a missing receipt share the same outcome.
    return null;
  }
}

type Host = {
  origin: string;
  webRoot: string;
  directory?: boolean;
  // The internal identity host owns the per-principal pool mapping.
  resolve(digest: Buffer, assertion?: string): Promise<OperatorAccess | null>;
  // Restricted diagnostics sink, never browser-controlled values.
  denied(): void;
  controlFailed(): void;
  observer: DeliveryAccess;
  send: Sender;
};

type Reply = (status: number, body?: unknown) => void;
type QueueItem = Awaited<ReturnType<OperatorAccess['queue']>>[number];
type Principal = { operator: OperatorAccess; digest: Buffer };
const onboardingReason = 'initial_administrator_onboarding';

function matchesHost(request: IncomingMessage, origin: string) {
  const site = new URL(origin);
  if (site.origin !== origin || request.headers.host !== site.host) return false;
  return site.protocol === 'https:' || (site.protocol === 'http:' && site.hostname === '127.0.0.1');
}

type PanelRoute = { purpose: 'onboarding' | 'features'; kind: 'page' | 'api' };

function route(method: string | undefined, path: string): PanelRoute | 'root' | 'missing' | 'asset' | 'ready' {
  if (method === 'GET') {
    if (path === '/') return 'root';
    if (path === '/health/ready') return 'ready';
    if (/^\/assets\/[\w.-]+$/.test(path)) return 'asset';
    if (path === '/internal/onboarding') return { purpose: 'onboarding', kind: 'page' };
    if (path === '/internal/features') return { purpose: 'features', kind: 'page' };
  }
  if (path === '/internal/api/onboarding') return { purpose: 'onboarding', kind: 'api' };
  if (path === '/internal/api/features') return { purpose: 'features', kind: 'api' };
  return 'missing';
}

async function resolvePrincipal(request: IncomingMessage, host: Host): Promise<Principal | null> {
  const prefix = '__Host-operator=';
  const cookies = request.headers.cookie?.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  if (cookies?.length !== 1) return null;
  const token = cookies[0].slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const digest = createHash('sha256').update(token).digest();
  const assertion = request.headers['x-goog-iap-jwt-assertion'];
  const operator = await host.resolve(digest, typeof assertion === 'string' ? assertion : undefined);
  return operator ? { operator, digest } : null;
}

function fingerprint(row: QueueItem) {
  return createHash('sha256').update(JSON.stringify([
    row.approval, row.request, row.evidence, row.organization, row.recipient, row.email, row.replacement,
  ])).digest('hex');
}

// The client sees a selection key. Approval and evidence IDs remain server-side.
function publicItem(row: QueueItem) {
  return {
    verificationRequired: row.request ? true : undefined,
    key: fingerprint(row), organization: row.organization, recipient: row.recipient, email: row.email,
    replacement: row.replacement, firm: row.firm, expiry: row.expiry, delivery: row.delivery,
    reference: row.reference, until: row.until, remaining: row.remaining,
  };
}

async function submitOnboarding(host: Host, { operator, digest }: Principal,
  body: Record<string, unknown>, reply: Reply) {
  if (Object.keys(body).length !== 4) return reply(403);
  const queue = await operator.queue(digest);
  const item = queue.find(row => fingerprint(row) === body.key);
  if (!item || body.email !== item.email) return reply(403);

  // Only a preassigned request can be verified. Sending requires a fresh
  // selection from the verified queue and its new evidence-bound key.
  if (item.request !== null) {
    if (body.confirm !== 'verify' || body.reason !== 'existing_contact_confirmed') return reply(403);
    const recorded = await operator.confirmRecipient(digest, item.approval, item.request, item.email);
    if (!recorded) return declined(host, reply);
    return reply(200, { recorded: true });
  }

  const intent = item.replacement ? 'replace' : 'issue';
  if (body.confirm !== intent || body.reason !== onboardingReason) return reply(403);
  const receipt = await dispatchConfirmed(operator, host, item.approval,
    { digest, evidence: item.evidence, email: item.email, reason: onboardingReason });
  if (!receipt) {
    // A zero-row issue may mean a stale decision or a rolled-back audit
    // write. Signal the uncertainty once without disclosing the cause.
    signalFailure(host.controlFailed);
    return reply(409);
  }
  reply(200, receipt);
}

function confirmedFeature(body: Record<string, unknown>): FeatureChange | null {
  const { firm, feature, enabled, expected, reason, confirm } = body;
  if (Object.keys(body).length !== 6 || !uuid(firm) || !featureName(feature)) return null;
  if (typeof enabled !== 'boolean' || confirm !== (enabled ? 'enable' : 'disable')) return null;
  if (expected !== null && !uuid(expected)) return null;
  if (reason !== 'approved_rollout' && reason !== 'support_request' && reason !== 'incident_response') return null;
  return { firm, feature, enabled, expected, reason };
}

async function readCommand(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    if ((size += part.length) > 2048) return null;
    parts.push(part);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid command');
  return body;
}

async function prepareTestFirm(body: Record<string, unknown>, host: Host, principal: Principal, reply: Reply) {
  const { label } = body;
  if (Object.keys(body).length !== 2 || typeof label !== 'string' || label.length > 48 ||
      !/^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(label)) return reply(403);
  const { operator, digest } = principal;
  if (!await operator.canPrepareTestFirm()) return reply(403);
  if (!await operator.prepareTestFirm(digest, label)) return declined(host, reply);
  return reply(200, { prepared: true });
}

async function submit(request: IncomingMessage, host: Host, principal: Principal, target: 'onboarding' | 'features', reply: Reply) {
  if (request.method !== 'POST' || request.headers.origin !== host.origin ||
      request.headers['content-type'] !== 'application/json') return reply(403);
  let body;
  try {
    body = await readCommand(request);
  } catch {
    return reply(403);
  }
  if (!body) return reply(400);
  const { operator, digest } = principal;
  if (target === 'features') {
    const change = confirmedFeature(body);
    if (!change) return reply(403);
    // Current assignment, release, version and audit are one protected transaction.
    if (!await operator.setFeature(digest, change)) return declined(host, reply);
    return reply(200, { changed: true });
  }
  if (body.confirm === 'prepare-test-firm') return prepareTestFirm(body, host, principal, reply);
  return submitOnboarding(host, principal, body, reply);
}

async function panel(request: IncomingMessage, response: ServerResponse, host: Host, target: PanelRoute, reply: Reply) {
  const principal = await resolvePrincipal(request, host);
  if (!principal) return reply(403);
  if (request.method !== 'GET' && target.kind === 'api') {
    return await submit(request, host, principal, target.purpose, reply);
  }
  // Even the HTML requires a fresh, purpose-specific MFA check under the named login.
  const { operator, digest } = principal;
  if (target.purpose === 'features') {
    const rows = await operator.features(digest);
    if (target.kind === 'page') return serve(response, host.webRoot, 'index.html');
    return reply(200, rows);
  }
  const [rows, allowed] = await Promise.all([
    operator.queue(digest),
    target.kind === 'api' && operator.canPrepareTestFirm(),
  ]);
  if (target.kind === 'page') return serve(response, host.webRoot, 'index.html');
  if (host.directory) response.setHeader('X-Principle-Directory', 'enabled');
  if (allowed) response.setHeader('X-Principle-Test-Firms', 'allowed');
  reply(200, rows.map(publicItem));
}

// Diagnostics must not disclose the error or change the access decision.
function signalFailure(record: () => void) {
  try { record(); } catch { /* Fail closed even when logging is unavailable. */ }
}

function declined(host: Host, reply: Reply) {
  signalFailure(host.denied);
  return reply(409);
}

function deniedSession(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'P0001' &&
    (error.message === 'unavailable' || error.message === 'operator unavailable');
}

async function landingPath(request: IncomingMessage, host: Host) {
  const principal = await resolvePrincipal(request, host);
  if (!principal) return '/internal/sign-in';

  // A cookie can outlive its session. The destination checks access again.
  try {
    await principal.operator.queue(principal.digest);
    return '/internal/onboarding';
  } catch (error) {
    if (!deniedSession(error)) throw error;
    signalFailure(host.denied);
    return '/internal/sign-in';
  }
}

// Separate origin and listener. No serving CLI, customer routes or session issuer.
function createOperatorServer(host: Host) {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const reply: Reply = (status, body) => {
      if (status === 403 || status === 400) signalFailure(host.denied);
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body && JSON.stringify(body));
    };
    try {
      if (!matchesHost(request, host.origin)) return reply(403);
      const path = request.url ?? '';
      const target = route(request.method, path);
      if (target === 'root') {
        const location = await landingPath(request, host);
        response.writeHead(303, { Location: location }).end();
        return;
      }
      if (target === 'ready') return reply(204);
      if (target === 'asset') {
        await serve(response, host.webRoot, path);
        return;
      }
      if (target === 'missing') return reply(404);

      await panel(request, response, host, target, reply);
    } catch (error) {
      signalFailure(deniedSession(error) ? host.denied : host.controlFailed);
      if (!response.headersSent) response.writeHead(403, { 'Content-Type': 'application/json' }).end();
    }
  });
}

export { createOperatorServer };
export type { Dispatch, Sender, Host };
