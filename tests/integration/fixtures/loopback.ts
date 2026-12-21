import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { loopback } from '../../../apps/api/src/server.ts';

async function reserveLoopback() {
  const reserve = createServer();
  try {
    reserve.listen(0, loopback);
    await once(reserve, 'listening');
    const address = reserve.address();
    assert.ok(address && typeof address === 'object', 'loopback reservation');
    return address;
  } finally {
    await reserve[Symbol.asyncDispose]();
  }
}

export { reserveLoopback };
