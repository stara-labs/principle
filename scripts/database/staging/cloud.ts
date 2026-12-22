import { readFile } from 'node:fs/promises';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { requireCheck } from './checker.ts';

type Mode = 'source-ids' | 'capture' | 'restore-ids' | 'compare';
const project = 'principle-staging-202611';
const bucket = project + '-baseline-evidence';
const metadata = 'http://metadata.google.internal/computeMetadata/v1/';

async function runtime(path: string) {
  const response = await fetch(metadata + path, {
    headers: { 'Metadata-Flavor': 'Google' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  requireCheck(response.ok && response.headers.get('Metadata-Flavor') === 'Google');
  return response.text();
}

async function verifyRuntime(mode: Mode) {
  const [projectId, account, region] = await Promise.all([
    runtime('project/project-id'),
    runtime('instance/service-accounts/default/email'),
    runtime('instance/region'),
  ]);
  requireCheck(projectId === project);
  requireCheck(account === 'stage-baseline-' + mode + '@' + project + '.iam.gserviceaccount.com');
  requireCheck(/^projects\/[0-9]+\/regions\/us-central1$/.test(region));
}

async function readSecret(kind: 'approval' | 'logins') {
  const path = kind === 'approval' ? '/var/run/check/approval.json' : '/var/run/logins/passwords';
  const bytes = await readFile(path);
  requireCheck(bytes.length > 0 && bytes.length <= 16384);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function privateAccess(instance: string) {
  const connector = new Connector();
  // Close only after the SDK has resolved its instance cache.
  const options = await connector.getOptions({
    instanceConnectionName: project + ':us-central1:' + instance,
    ipType: IpAddressTypes.PRIVATE,
  });
  return { stream: options.stream, close: () => connector.close() };
}

async function storeEvidence(mode: Mode, reference: string, result: string, expiresAt: number) {
  const path = mode + '/' + reference + '.json';
  const url = new URL('https://storage.googleapis.com/upload/storage/v1/b/' + bucket + '/o');
  url.searchParams.set('uploadType', 'media');
  url.searchParams.set('name', path);
  url.searchParams.set('ifGenerationMatch', '0');
  url.searchParams.set('fields', 'bucket,name,generation');
  const token = JSON.parse(await runtime('instance/service-accounts/default/token'));
  requireCheck(typeof token.access_token === 'string' && token.access_token.length > 0);
  requireCheck(Date.now() < expiresAt);
  // One create attempt. A lost response must be reconciled privately by object name.
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' },
    body: result,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  requireCheck(response.ok);
  const stored = await response.json();
  requireCheck(stored.bucket === bucket && stored.name === path);
  requireCheck(typeof stored.generation === 'string' && /^[1-9][0-9]*$/.test(stored.generation));
}

export { privateAccess, readSecret, storeEvidence, verifyRuntime };
export type { Mode };
