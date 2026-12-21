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

export async function verifyCandidate(options) {
  return check(options, {});
}

function matchesTarget(origin, audience, target) {
  if (typeof audience !== 'string' || !service.test(audience)) return false;
  if (target === 'serving') return origin === audience;
  if (target === 'candidate') return origin === audience.replace('https://', 'https://candidate---');
  return false;
}

async function check({ origin, audience, request = fetch, target = 'candidate' }, progress) {
  if (!matchesTarget(origin, audience, target)) throw new Error('Invalid candidate origin or audience');
  const tokenUrl = new URL(metadata);
  tokenUrl.searchParams.set('audience', audience);
  tokenUrl.searchParams.set('format', 'full');
  const options = headers => ({ headers, redirect: 'error', signal: AbortSignal.timeout(8000) });
  // Only fixed stage names and normalized HTTP codes enter the CLI report.
  async function read(phase, url, headers) {
    progress.phase = phase;
    progress.status = undefined;
    const response = await request(url, options(headers));
    const status = response.status;
    if (Number.isInteger(status) && status >= 100 && status <= 599) progress.status = status;
    return body(response);
  }
  const token = (await read('identity', tokenUrl.href, { 'Metadata-Flavor': 'Google' })).trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid identity token');
  const headers = { Authorization: `Bearer ${token}` };
  const ready = JSON.parse(await read('readiness', origin + '/health/ready', headers));
  const readinessStatus = progress.status;
  const sample = JSON.parse(await read('sample', origin + '/api/records/sample-return', headers));
  const sampleStatus = progress.status;
  const page = await read('shell', origin + '/', headers);
  // Preserve the original request order and validate only after all three reads.
  if (ready?.status !== 'ok') {
    progress.phase = 'readiness';
    progress.status = readinessStatus;
    throw new Error('Expected readiness, synthetic sample and web shell');
  }
  if (sample?.key !== 'sample-return' || sample.label !== 'Sample return') {
    progress.phase = 'sample';
    progress.status = sampleStatus;
    throw new Error('Expected readiness, synthetic sample and web shell');
  }
  if (!page.includes('id="root"')) {
    throw new Error('Expected readiness, synthetic sample and web shell');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const started = performance.now();
  const progress = { phase: 'configuration' };
  const report = outcome => JSON.stringify({
    phase: progress.phase, outcome, elapsedMs: Math.round(performance.now() - started), status: progress.status,
  });
  try {
    await check({ origin: process.env.APP_ORIGIN, audience: process.env.APP_AUDIENCE,
      target: process.env.APP_TARGET }, progress);
    console.log(report('passed'));
  } catch {
    console.error(report('failed'));
    process.exitCode = 1;
  }
}
