import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { identity, workIdentity, type JWTVerifyGetKey } from '../server/iap.ts';
import { verifyOperatorProof, verifySetupProof, type ProofDependencies } from './proof.ts';
import type { issuerAccess } from './database/issuer.repository.ts';
import { activeSetupExpiry, type OperatorBinding, type Profile } from './profile.ts';

type Host = {
  profile: Profile;
  sessions: Pick<ReturnType<typeof issuerAccess>, 'issue' | 'revoke'>;
  directory?: ReturnType<typeof issuerAccess>['directory'];
  webRoot: string;
  iapKey?: JWTVerifyGetKey;
  provider?: ProofDependencies;
};

const cookieName = '__Host-operator';
const cookieFlags = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const contentTypes = new Map([['.js', 'text/javascript'], ['.css', 'text/css'], ['.woff2', 'font/woff2']]);

function protect(response: ServerResponse) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
    "connect-src 'self' https://identitytoolkit.googleapis.com", "frame-ancestors 'none'",
    "base-uri 'none'", "form-action 'none'",
  ].join('; '));
  response.setHeader('X-Content-Type-Options', 'nosniff');
}

async function readPage(host: Host, operator: OperatorBinding, path: string, response: ServerResponse) {
  if (path === '/internal/sign-in/config') {
    const { apiKey, tenantId } = host.profile;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    const setupExpiresAt = activeSetupExpiry(operator);
    response.end(JSON.stringify({ email: operator.email, apiKey, tenantId, setupExpiresAt,
      managed: host.directory && true, directoryOnly: operator.user === 'directory' || undefined }));
    return;
  }
  const asset = /^\/internal\/sign-in\/(assets\/[\w-]+\.(?:js|css|woff2))$/.exec(path);
  const page = path === '/internal/sign-in' || path === '/internal/sign-in/logout';
  if (!page && !asset) return response.writeHead(404).end();
  const file = asset?.[1] ?? 'index.html';
  const type = contentTypes.get(extname(file)) ?? 'text/html; charset=utf-8';
  const bytes = await readFile(join(host.webRoot, file));
  response.writeHead(200, { 'Content-Type': type }).end(bytes);
}

async function readSubmission(request: IncomingMessage, origin: string) {
  if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') return null;
  if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') return null;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 16384) return null;
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || Array.isArray(body) || typeof body !== 'object') return null;
  return body as Record<string, unknown>;
}

function digest(token: string) {
  return createHash('sha256').update(token).digest();
}

async function createSession(host: Host, operator: OperatorBinding, idToken: string) {
  const proof = await verifyOperatorProof(idToken, operator, host.profile, host.provider);
  if (!proof) return null;
  const token = randomBytes(32).toString('base64url');
  const saved = await host.sessions.issue(operator, digest(token), proof.authTime, proof.expiresAt);
  const remaining = Math.floor(proof.expiresAt - Date.now() / 1000);
  if (!saved || remaining <= 0) return null;
  return cookieName + '=' + token + '; ' + cookieFlags + '; Max-Age=' + remaining;
}

async function endSession(host: Host, operator: OperatorBinding, request: IncomingMessage, body: Record<string, unknown>) {
  if (Object.keys(body).length !== 0) return null;
  const prefix = cookieName + '=';
  const cookies = request.headers.cookie?.split(';').map(item => item.trim()).filter(item => item.startsWith(prefix));
  if (cookies?.length !== 1) return null;
  const token = cookies[0].slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if (!await host.sessions.revoke(operator, digest(token))) return null;
  return cookieName + '=; ' + cookieFlags + '; Max-Age=0';
}

function deny(response: ServerResponse, reason: 'access' | 'control' = 'access') {
  try {
    if (reason === 'control') console.error('operator.identity.control.failed');
    else console.warn('operator.identity.access.denied');
  } catch {
    // Telemetry never changes the decision or includes the underlying error.
  }
  return response.writeHead(403).end();
}

async function sessionResponse(response: ServerResponse, change: Promise<string | null>) {
  let cookie: string | null;
  try {
    cookie = await change;
  } catch {
    // The repository could not confirm session issuance or revocation.
    return deny(response, 'control');
  }
  if (!cookie) return deny(response);
  return response.writeHead(204, { 'Set-Cookie': cookie }).end();
}

async function submit(host: Host, operator: OperatorBinding, request: IncomingMessage, response: ServerResponse) {
  const body = await readSubmission(request, host.profile.origin);
  if (!body) return deny(response);

  if (request.url === '/internal/sign-in/logout') {
    return sessionResponse(response, endSession(host, operator, request, body));
  }

  if (Object.keys(body).length !== 1 || typeof body.idToken !== 'string') return deny(response);
  if (request.url === '/internal/sign-in/setup') {
    const allowed = await verifySetupProof(body.idToken, operator, host.profile, host.provider);
    if (!allowed) return deny(response);
    return response.writeHead(204).end();
  }
  if (request.url !== '/internal/sign-in/session') return deny(response);
  return sessionResponse(response, createSession(host, operator, body.idToken));
}

async function resolveOperator(host: Host, assertion: string) {
  if (!host.directory) return identity(host.profile, assertion, host.iapKey);
  const work = await workIdentity(host.profile, assertion, host.iapKey);
  if (work) return host.directory(work.subject, work.email);
}

async function handle(host: Host, request: IncomingMessage, response: ServerResponse) {
  protect(response);
  if (request.headers.host !== new URL(host.profile.origin).host) return deny(response);
  const assertion = request.headers['x-goog-iap-jwt-assertion'];
  if (typeof assertion !== 'string') return deny(response);
  const operator = await resolveOperator(host, assertion);
  if (!operator) return deny(response);
  if (request.method === 'GET') return readPage(host, operator, request.url ?? '', response);
  if (request.method !== 'POST') return response.writeHead(405).end();
  return submit(host, operator, request, response);
}

function createIdentityServer(host: Host) {
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (request, response) => {
    handle(host, request, response).catch(() => {
      // No raw assertion, token, database diagnostics or ambiguous success in the response.
      if (!response.headersSent) deny(response);
    });
  });
}

export { createIdentityServer };
