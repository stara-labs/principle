import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from './app.ts';

test('readiness follows the database and examples are returned from the data source', async (t) => {
  let available = true;
  const examples = [{ id: 2, name: 'Synthetic unit example' }];
  const server = createApp({
    check: async () => {
      if (!available) throw new Error('Database unavailable');
    },
    listExamples: async () => examples
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;

  const ready = await fetch(`${url}/ready`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { ready: true });
  const response = await fetch(`${url}/api/examples`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), examples);

  available = false;
  const unready = await fetch(`${url}/ready`);
  assert.equal(unready.status, 503);
  assert.deepEqual(await unready.json(), { ready: false });
});
