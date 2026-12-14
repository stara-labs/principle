import { pathToFileURL } from 'node:url';

const service = /^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9-]+)?\.run\.app$/;
const MAX_BYTES = 64 * 1024;
const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity';

async function body(response) {
  if (!response.ok || !response.body) throw new Error('Unexpected HTTP response');
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('Response exceeded size limit');
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(parts).toString('utf8');
}

export async function verifyCandidate({ origin, audience, request = fetch, target = 'candidate' }) {
  if (typeof audience !== 'string' || !service.test(audience) ||
      !['candidate', 'serving'].includes(target) ||
      origin !== (target === 'serving' ? audience : audience.replace('https://', 'https://candidate---'))) {
    throw new Error('Invalid candidate origin or audience');
  }
  const tokenUrl = new URL(metadata);
  tokenUrl.searchParams.set('audience', audience);
  tokenUrl.searchParams.set('format', 'full');
  const options = headers => ({ headers, redirect: 'error', signal: AbortSignal.timeout(8000) });
  const token = (await body(await request(tokenUrl.href, options({ 'Metadata-Flavor': 'Google' })))).trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid identity token');
  const headers = { Authorization: `Bearer ${token}` };
  const read = path => request(origin + path, options(headers)).then(body);
  const ready = JSON.parse(await read('/health/ready'));
  const sample = JSON.parse(await read('/api/records/sample-return'));
  const page = await read('/');
  if (ready.status !== 'ok' || sample.key !== 'sample-return' || sample.label !== 'Sample return' || !page.includes('id="root"')) {
    throw new Error('Expected readiness, synthetic sample and web shell');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyCandidate({ origin: process.env.APP_ORIGIN, audience: process.env.APP_AUDIENCE,
      target: process.env.APP_TARGET });
    console.log('Private staging app has a healthy web shell and the expected synthetic sample.');
  } catch {
    // Do not emit connection metadata, tokens, payloads or response headers.
    console.error('Private staging candidate HTTP verification failed.');
    process.exitCode = 1;
  }
}
