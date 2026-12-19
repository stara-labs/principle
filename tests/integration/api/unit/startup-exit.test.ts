import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const fixture = new URL('../../fixtures/stalled-connector.mjs', import.meta.url);
const cases = [
  {
    args: ['src/server.ts'],
    role: 'runtime',
    expected: 'API database initialization failed (connector metadata: deadline exceeded).\n',
  },
  ...['migrate', 'seed'].map(action => ({
    args: ['../../deploy/database/src/migrate.ts', action],
    role: 'migrator',
    expected: `Database ${action} startup failed (connector metadata: deadline exceeded).\n`,
  })),
];

for (const { args, role, expected } of cases) {
  test(`${args.join(' ')} exits even when the connector keeps Node alive`, { timeout: 10_000 }, async t => {
    const result = await run(process.execPath, ['--import', fixture.href, ...args], {
      cwd: new URL('../../../../apps/api/', import.meta.url),
      env: {
        PORT: '0',
        CLOUD_SQL_INSTANCE: 'test-project:us-central1:test-instance',
        DATABASE_URL: `postgresql://principle_staging_${role}:synthetic-test-password@localhost/principle_staging`,
      },
      timeout: 5_000,
    }).then(() => { throw new Error('stalled process exited successfully'); },
      (error: { code: number, killed: boolean, stdout: string, stderr: string }) => error);
    await t.test('fails startup', () => assert.equal(result.code, 1));
    await t.test('exits before watchdog', () => assert.equal(result.killed, false));
    await t.test('silent stdout', () => assert.ok(result.stdout === ''));
    await t.test('bounded failure diagnostic', () => assert.ok(result.stderr === expected));
  });
}
