import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const loopback = '127.0.0.1';

export function createApiServer() {
  return createServer((request, response) => {
    const healthy = request.method === 'GET' && request.url === '/health';
    response.writeHead(healthy ? 200 : 404, {
      'content-type': 'application/json',
    });
    response.end(JSON.stringify(healthy ? { status: 'ok' } : { error: 'not found' }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createApiServer();
  server.listen(Number(process.env.PORT ?? 3000), loopback, () => {
    const address = server.address();
    if (address && typeof address === 'object') {
      console.log(`API listening at http://${address.address}:${address.port}`);
    }
  });
}
