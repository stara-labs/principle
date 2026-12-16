import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

// Disposable fixture: identical contact data and independent memberships.
// No provider credential, application login or admin endpoint is simulated.
const contact = 'synthetic-contact';
const membership = firm => ({ firm, contact, identity: randomUUID(), id: randomUUID(), active: true, generation: 0 });
const a = membership('A');
const b = membership('B');
assert.notEqual(a.identity, b.identity);
assert.notEqual(a.id, b.id);
const sessions = new Map();
function issue(member) {
  const key = randomUUID();
  sessions.set(key, { member, generation: member.generation });
  return key;
}
const first = issue(a);
const second = issue(a);
const other = issue(b);
const server = createServer((request, response) => {
  const session = sessions.get(request.headers.authorization);
  const member = session?.member;
  const allowed = member?.active && session.generation === member.generation &&
    request.method === 'GET' && request.url === '/firms/' + member.firm + '/record';
  response.writeHead(allowed ? 200 : 403).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
async function check(firm, key, expected) {
  const url = new URL('/firms/' + firm + '/record', 'http://127.0.0.1:' + server.address().port);
  const response = await fetch(url, { headers: { authorization: key } });
  assert.equal(response.status, expected);
  console.log('Firm', firm, response.status);
}
try {
  await check('A', first, 200);
  await check('A', second, 200);
  await check('B', other, 200);
  await check('B', first, 403);
  a.active = false;
  a.generation++;
  await check('A', first, 403);
  await check('A', second, 403);
  await check('B', other, 200);
  a.active = true;
  await check('A', first, 403);
  await check('A', second, 403);
} finally {
  await new Promise(resolve => server.close(resolve));
  assert.equal(server.listening, false);
}
