import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { verifySchema } from '../../../../deploy/database/src/verify.ts';

type Drift = readonly [name: string, alter: string, restore: string];

// Simulate one change using the disposable owner. The same restricted
// principal that deployed this schema must reject it and accept its repair.
async function checkDrift(t: TestContext, db: Pool, runner: Pool, area: string, cases: readonly Drift[]) {
  await verifySchema(runner);
  for (const [reason, alter, restore] of cases) {
    await db.query(alter);
    try {
      await t.test(area + ' / reject ' + reason, () =>
        assert.rejects(verifySchema(runner), /Unexpected migration state/));
    } finally {
      await db.query(restore);
    }
    await verifySchema(runner);
  }
}

export { checkDrift };
