import { createServer } from 'node:http';

const { REVISION, PORT = '8080' } = process.env;
if (!REVISION || !/^[a-f0-9]{40}$/.test(REVISION)) {
  throw new Error('No valid commit marker was provided.');
}

createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/commit.txt') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  }).end(REVISION + '\n');
}).listen(Number(PORT), '0.0.0.0');
