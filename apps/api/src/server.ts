import type { ActivationHandler } from './initial-activation.ts';
import { invitations, type Invitations } from './invitations.ts';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDatabase, databaseDeadlineMs } from './db.ts';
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

  // These two review URLs render fixtures, not authenticated product roles.
  if (rawPath === '/' || rawPath === '/preview/cpa' || rawPath === '/preview/client') {
    pathname = '/index.html';
  }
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
) {
  const file = webFilePath(webRoot, requestUrl);
  if (!file) return false;
  const contentType = webContentTypes.get(extname(file)) ?? 'application/octet-stream';
  try {
    const bytes = await readFile(file);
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
        return serveRecord(response, database, 'readiness');
      case '/api/records/sample-return':
        return serveRecord(response, database, 'sample');
    }
  }

  const head = request.method === 'HEAD';
  if (webRoot && request.url && (get || head) &&
      await serveWebFile(response, webRoot, request.url, head)) {
    return;
  }
  sendJson(response, 404, { error: 'not found' });
}

async function serveRecord(response: ServerResponse, database: ReturnType<typeof createDatabase> | undefined,
  operation: 'readiness' | 'sample') {
  if (!database) {
    sendJson(response, 503, { error: 'service unavailable' });
    return;
  }

  try {
    if (operation === 'readiness') {
      await database.checkReadiness();
      sendJson(response, 200, { status: 'ok' });
      return;
    }
    const record = await database.readSample();
    if (record) {
      sendJson(response, 200, record);
    } else {
      sendJson(response, 404, { error: 'not found' });
    }
  } catch {
    sendJson(response, 503, { error: 'service unavailable' });
  }
}

function createApiServer(
  database?: ReturnType<typeof createDatabase>,
  webRoot?: string,
  staff?: Invitations,
  activation?: ActivationHandler,
  organization?: ActivationHandler,
) {
  // The default listener supplies none of these handlers. Register only the
  // paths owned by the protected composition, including its optional pages.
  const routes = new Map<string, ActivationHandler>();
  const pages = new Set<string>();
  if (activation) {
    routes.set('/api/initial/sign-in', activation);
    routes.set('/api/initial/provider', activation);
    routes.set('/api/initial/activation', activation);
    routes.set('/api/initial/verification', activation);
    pages.add('/activate');
    pages.add('/sign-in');
  }
  if (staff) {
    routes.set('/api/admin/invitations', (request, response) => invitations(request, response, staff));
    if (organization) {
      pages.add('/organization');
    } else if (webRoot) {
      routes.set('/admin/invitations', (request, response) =>
        invitations(request, response, staff, () => serveWebFile(response, webRoot, '/', false)));
    }
  }

  const server = createServer(async (request, response) => {
    const url = request.url ?? '';
    const handler = routes.get(url);
    if (handler) return handler(request, response);
    if (organization && staff && url.startsWith('/api/organization/')) return organization(request, response);
    if (request.method === 'GET' && webRoot && pages.has(url)) {
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
      if (await serveWebFile(response, webRoot, '/', false)) return;
    }
    return servePublicRequest(request, response, database, webRoot);
  });
  server.once('close', () => { void database?.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { DATABASE_URL, CLOUD_SQL_INSTANCE, WEB_ROOT } = process.env;
    let database: ReturnType<typeof createDatabase> | undefined;
    // A configured staging instance must use the connector, even if its secret is missing.
    if (CLOUD_SQL_INSTANCE !== undefined || DATABASE_URL) {
      const { pool, close } = await openDatabasePool(DATABASE_URL ?? '', CLOUD_SQL_INSTANCE, 'runtime', {
        max: 4,
        connectionTimeoutMillis: databaseDeadlineMs,
      });
      database = createDatabase(pool, close);
    }
    const server = createApiServer(database, WEB_ROOT);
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

export { createApiServer, loopback };
