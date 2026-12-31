import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type createDatabase, databaseDeadlineMs, DatabaseDeadlineError, prepareDatabase } from './db.ts';
import { openDatabasePool, PrivateDatabaseStartupError } from './database-connection.ts';

const loopback = '127.0.0.1';

const webContentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);

function sendJson(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function webFilePath(webRoot: string, requestUrl: string) {
  const rawPath = requestUrl.split('?', 1)[0];
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  if (pathname.endsWith('.html')) return null;
  if (!pathname.startsWith('/') || pathname.includes('\\') || pathname.includes('\0')) {
    return null;
  }

  const segments = pathname.slice(1).split('/');
  if (segments[0] === 'api' || segments[0] === 'health' ||
      segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }

  return join(webRoot, ...segments);
}

async function serveWebFile(
  response: ServerResponse,
  webRoot: string,
  requestUrl: string,
  head: boolean,
  page: 'enabled' | 'disabled' | undefined = undefined,
) {
  const file = page ? join(webRoot, 'index.html') : webFilePath(webRoot, requestUrl);
  if (!file) return false;
  const contentType = webContentTypes.get(extname(file)) ?? 'application/octet-stream';
  try {
    const source = await readFile(file);
    const bytes = page === 'disabled'
      ? Buffer.from(source.toString().replace('id="root"', 'id="root" data-customer="disabled"'))
      : source;
    response.writeHead(200, { 'content-type': contentType, 'content-length': bytes.length });
    response.end(head ? undefined : bytes);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return false;
    sendJson(response, 500, { error: 'internal server error' });
    return true;
  }
}

async function servePublicRequest(request: IncomingMessage, response: ServerResponse,
  database?: ReturnType<typeof createDatabase>, webRoot?: string) {
  const get = request.method === 'GET';
  if (get) {
    switch (request.url) {
      case '/health':
        return sendJson(response, 200, { status: 'ok' });
      case '/health/ready':
        return serveReadiness(response, database);
    }
  }

  const head = request.method === 'HEAD';
  if (webRoot && request.url && (get || head) &&
      await serveWebFile(response, webRoot, request.url, head)) {
    return;
  }
  sendJson(response, 404, { error: 'not found' });
}

async function serveReadiness(response: ServerResponse, database?: ReturnType<typeof createDatabase>) {
  if (!database) {
    sendJson(response, 503, { error: 'service unavailable' });
    return;
  }

  try {
    await database.checkReadiness();
    sendJson(response, 200, { status: 'ok' });
  } catch (error) {
    if (error instanceof DatabaseDeadlineError) {
      console.warn('Database readiness deadline exceeded.');
    }
    sendJson(response, 503, { error: 'service unavailable' });
  }
}

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
type PageGuard = (request: IncomingMessage, response: ServerResponse, render: () => Promise<boolean>) => Promise<void>;
type Routes = {
  api(path: `/api/${string}`, handler: Handler): void;
  page(path: `/${string}`, guard?: PageGuard): void;
};
type RegisterRoutes = (routes: Routes) => void;

function pageHandler(webRoot?: string, guard?: PageGuard, enabled = true): Handler {
  return async (request, response) => {
    const render = async () => !!webRoot && serveWebFile(response, webRoot, '/', false, enabled ? 'enabled' : 'disabled');
    if (guard) return guard(request, response, render);
    if (request.method === 'GET') {
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
      if (await render()) return;
    }
    sendJson(response, 404, { error: 'not found' });
  };
}

async function redirectToSignIn(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== 'GET') return sendJson(response, 404, { error: 'not found' });
  response.writeHead(302, { Location: '/sign-in', 'Cache-Control': 'private, no-store' }).end();
}

function createApiServer(
  database?: ReturnType<typeof createDatabase>,
  webRoot?: string,
  features: readonly RegisterRoutes[] = [],
) {
  // Build once before listen. A conflicting declaration must never replace a guard.
  const reserved = new Set(['/health', '/health/ready']);
  const routes = new Map<string, Handler>();
  function add(path: string, handler: Handler) {
    if (reserved.has(path) || routes.has(path)) throw new Error('Duplicate feature route');
    routes.set(path, handler);
  }
  for (const register of features) {
    register({ api: add, page: (path, guard) => add(path, pageHandler(webRoot, guard)) });
  }

  // An unconfigured web host can explain why sign-in is unavailable,
  // but must never register identity APIs or accept a credential.
  if (webRoot && !routes.has('/sign-in')) {
    add('/sign-in', pageHandler(webRoot, undefined, false));
    add('/', pageHandler(webRoot, redirectToSignIn));
  }

  const server = createServer(async (request, response) => {
    const handler = routes.get(request.url ?? '');
    if (handler) return handler(request, response);
    return servePublicRequest(request, response, database, webRoot);
  });
  server.once('close', () => { void database?.close(); });
  return server;
}

async function configuredCustomer(webRoot?: string, target?: string) {
  const mode = process.env.CUSTOMER_PROFILE;
  if (mode === undefined) return;
  if (mode !== 'staging') throw new Error('Unexpected customer profile');
  const { stagingCustomer } = await import('./customer.ts');
  return stagingCustomer(webRoot, target);
}

async function start() {
  try {
    const { DATABASE_URL, CLOUD_SQL_INSTANCE, WEB_ROOT } = process.env;
    let database: ReturnType<typeof createDatabase> | undefined;
    // A configured staging instance must use the connector, even if its secret is missing.
    if (CLOUD_SQL_INSTANCE !== undefined || DATABASE_URL) {
      const { pool, close } = await openDatabasePool(DATABASE_URL ?? '', CLOUD_SQL_INSTANCE, 'runtime', {
        max: 4,
        connectionTimeoutMillis: databaseDeadlineMs,
      });
      database = await prepareDatabase(pool, close);
    }
    const customer = await configuredCustomer(WEB_ROOT, CLOUD_SQL_INSTANCE);
    const server = createApiServer(database, WEB_ROOT, customer?.routes);
    if (customer) server.once('close', () => { void customer.close(); });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => { server.close(); });
    }
    const host = process.env.API_HOST || loopback;
    server.listen(Number(process.env.PORT ?? 3000), host, () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        console.log(`API listening at http://${address.address}:${address.port}`);
      }
    });
  } catch (error) {
    const reason = error instanceof PrivateDatabaseStartupError ? ` (${error.message})` : '';
    // A timed-out SDK request can keep the event loop alive. Flush only the
    // sanitized message, then exit before Cloud Run's startup probe kills us.
    process.stderr.write(`API database initialization failed${reason}.\n`, () => process.exit(1));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void start();

export { createApiServer, loopback, redirectToSignIn };
export type { Handler, PageGuard, RegisterRoutes };
