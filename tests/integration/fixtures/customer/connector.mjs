// The packaged listener runs in the disposable PostgreSQL network namespace.
// Substitute only the private transport and secret mount. No external network.
import { writeFile } from 'node:fs/promises';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const instance = 'principle-staging-202611:us-central1:principle-staging-prisma';
Connector.prototype.getOptions = async options => {
  assert.equal(options.instanceConnectionName, instance, 'customer / expected private instance');
  assert.equal(options.ipType, IpAddressTypes.PRIVATE, 'customer / private connector');
  return { stream: () => new Socket() };
};

const [first, second] = process.env.SWAP_TENANTS === 'yes' ? ['two', 'one'] : ['one', 'two'];
const passwords = {};
for (const role of ['verifier','home','manager','notices','issuer','observer','sender']) passwords[role] = randomUUID();
await writeFile('/var/run/customer/config.json', JSON.stringify({
  project: 'principle-staging-202611', instance, origin: 'https://staging.principle.tax',
  delivery: 'synthetic-sink', browserKey: 'AIza' + 'a'.repeat(35), passwords,
  firms: [
    { id: '00000000-0000-4000-8000-000000000001', tenant: first },
    { id: '00000000-0000-4000-8000-000000000002', tenant: second },
  ],
}));
