import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { join, extname } from 'node:path';
import { workIdentity, type JWTVerifyGetKey } from '../server/iap.ts';
import { execute, digest, type Services } from './workflow.ts';

type Host = Services & { origin: string; audience: string; webRoot: string; iapKey?: JWTVerifyGetKey };
const root = '/internal/operators';
const types = new Map([['.js','text/javascript'],['.css','text/css'],['.woff2','font/woff2']]);

function session(request: IncomingMessage) {
  const prefix = '__Host-operator=';
  const keys = request.headers.cookie?.split(';').map(c => c.trim()).filter(c => c.startsWith(prefix));
  if (keys?.length !== 1) return undefined;
  const token = keys[0].slice(prefix.length);
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) return digest(token);
}

async function readInput(request: IncomingMessage, origin: string) {
  if (request.method !== 'POST' || request.url !== root + '/action' ||
    request.headers.origin !== origin || request.headers['content-type'] !== 'application/json' ||
    (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin')) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
}

async function servePage(host: Host, request: IncomingMessage, response: ServerResponse) {
  const path = request.url ?? '';
  const asset = /^\/internal\/operators\/(assets\/[\w-]+\.(?:js|css|woff2))$/.exec(path);
  if (!asset && ![root,root + '/setup',root + '/forgot'].includes(path)) return response.writeHead(404).end();
  const file = asset?.[1] ?? 'index.html';
  const bytes = await readFile(join(host.webRoot, file));
  return response.writeHead(200, { 'Content-Type': types.get(extname(file)) ?? 'text/html; charset=utf-8' }).end(bytes);
}

async function handle(host: Host, request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Cache-Control','private, no-store');
  response.setHeader('Referrer-Policy','no-referrer');
  response.setHeader('X-Content-Type-Options','nosniff');
  response.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
  const assertion = request.headers['x-goog-iap-jwt-assertion'];
  if (request.headers.host !== new URL(host.origin).host || typeof assertion !== 'string') return response.writeHead(403).end();
  const work = await workIdentity(host, assertion, host.iapKey);
  if (!work || !/^accounts\.google\.com:[0-9]{10,30}$/.test(work.subject) ||
    !work.email.endsWith('@' + host.domain)) return response.writeHead(403).end();
  if (request.method === 'GET') return servePage(host, request, response);
  const input = await readInput(request, host.origin);
  if (!input) return response.writeHead(403).end();
  // The protected backend must overwrite this header at the load balancer.
  // Never forward user-supplied X-Forwarded-For lists or persist the address.
  const ip = request.headers['x-principle-client-ip'];
  const clientIp = typeof ip === 'string' && isIP(ip) ? ip : undefined;
  const result = await execute(host, { ...work, cookie: session(request), clientIp }, input);
  if (result.status === 'unavailable') console.warn('operator.accounts.denied');
  response.writeHead(result.status === 'unavailable' ? 403 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
}

function accountServer(host: Host) {
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    handle(host, req, res).catch(() => {
      console.error('operator.accounts.control.failed');
      if (!res.headersSent) res.writeHead(503).end();
    });
  });
}

export { accountServer };
