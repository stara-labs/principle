import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { lifecycleFixture, restrictedLogins, type Setup } from '../fixtures/access/lifecycle.ts';
import type { Snapshot } from '../fixtures/access/stale-restore.ts';
import { checkStaleRestore } from './stale-restore.ts';
import { checkFirmContainment } from './firm-containment.ts';
import type { Login } from './initial-invitation.ts';
import { privileged, removeActive } from './lifecycle/administrator.ts';
import { stagingNotices } from './lifecycle/staging-notices.ts';
import { concurrency } from './lifecycle/concurrency.ts';
import { ordinary } from './lifecycle/member.ts';
import { rollout } from './lifecycle/rollout.ts';
import { checkLifecycleSchema } from './lifecycle/migration.ts';
import { permissions } from './lifecycle/permissions.ts';

async function checkLifecycle(t: TestContext, db: Pool, runner: Pool, login: Login,
  issuer: Pool, observer: Pool, setup: Setup, snapshot: Snapshot) {
  await checkLifecycleSchema(t, db, runner);
  const logins = await restrictedLogins(db, login);
  const fixture = await lifecycleFixture(db, setup, logins, issuer, observer);
  try {
    await permissions(t, fixture, issuer, observer);
    await checkFirmContainment(t, fixture, setup);
    await ordinary(t, fixture);
    await privileged(t, fixture);
    await removeActive(t, fixture);
    await concurrency(t, fixture);
    await rollout(t, fixture);
    if (process.env.INVITE_BROWSER) {
      const { membershipPage } = await import('./membership-page.ts');
      await membershipPage(t, fixture, process.env.INVITE_BROWSER);
    }
    await stagingNotices(t, fixture);
    await checkStaleRestore(t, fixture, setup, snapshot);
  } finally {
    await fixture.close();
  }
  return logins;
}

export { checkLifecycle };
