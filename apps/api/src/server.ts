import { createServer } from 'node:http';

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

if (import.meta.main) {
  const port = 3000;
  createApiServer().listen(port, loopback, () => {
    console.log(`API listening at http://${loopback}:${port}`);
  });
}
