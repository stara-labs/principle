import { execFileSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';

function certificate() {
  // Generate both in memory. Only the certificate reaches the transport mock.
  const pem = execFileSync('openssl', [
    'req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', '-', '-subj', '/CN=fixture',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const privateKey = createPrivateKey(pem);
  const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'));
  return { privateKey, cert };
}

export { certificate };
