import assert from 'node:assert/strict';

export async function assertReadiness(baseUrl, ready) {
  const response = await fetch(new URL('/ready', baseUrl), {
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(response.status, ready ? 200 : 503);
  assert.deepEqual(await response.json(), { ready });
}

export async function assertFixture(baseUrl) {
  const response = await fetch(new URL('/api/examples', baseUrl), {
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: 1, name: 'Synthetic example' }]);
}
