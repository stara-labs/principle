import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createDatabase } from './db.ts';

export const loopback = '127.0.0.1';

function sendJson(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export function createApiServer(databaseUrl = process.env.DATABASE_URL) {
  const database = databaseUrl ? createDatabase(databaseUrl) : undefined;
  const server = createServer(async (request, response) => {
    const get = request.method === 'GET';
    if (get && request.url === '/health') {
      sendJson(response, 200, { status: 'ok' });
      return;
    }

    const readiness = get && request.url === '/health/ready';
    const sample = get && request.url === '/api/records/sample-return';
    if (!readiness && !sample) {
      sendJson(response, 404, { error: 'not found' });
      return;
    }

    if (!database) {
      sendJson(response, 503, { error: 'service unavailable' });
      return;
    }

    let record;
    try {
      record = await database.readSample();
    } catch {
      sendJson(response, 503, { error: 'service unavailable' });
      return;
    }

    if (readiness) {
      sendJson(response, 200, { status: 'ok' });
    } else if (record) {
      sendJson(response, 200, record);
    } else {
      sendJson(response, 404, { error: 'not found' });
    }
  });
  server.once('close', () => { void database?.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createApiServer();
  const host = process.env.API_HOST || loopback;
  server.listen(Number(process.env.PORT ?? 3000), host, () => {
    const address = server.address();
    if (address && typeof address === 'object') {
      console.log(`API listening at http://${address.address}:${address.port}`);
    }
  });
}
