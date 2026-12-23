import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Login } from './initial-invitation.ts';
import { administrator, memberRoles, type Setup } from '../fixtures/members/administrator.ts';
import { checkAcceptance, checkAttributionAndIsolation } from './members/acceptance.test.ts';
import { checkAdministrator } from './members/administrator.test.ts';
import { checkRaces } from './members/concurrency.test.ts';
import { checkLifecycle } from './members/lifecycle.test.ts';
import { checkMemberSchema } from './members/migration.test.ts';
import { checkGrants, checkMemberAccess } from './members/permissions.test.ts';

// The same firm and activation receipt must survive release checks. Observe the two
// accepted members' permissions before the lifecycle checks revoke their sessions.
async function checkMemberData(t: TestContext, db: Pool, runner: Pool, login: Login,
  issuer: Pool, observer: Pool, setup: Setup) {
  const roles = await memberRoles(db, login, issuer, observer);
  const firm = await administrator(db, setup, roles.verifier, 'Cedar Example');
  await checkMemberSchema(t, db, runner, firm);
  await checkGrants(t, db, roles);
  const other = await administrator(db, setup, roles.verifier, 'Lake Example');
  const members = await checkAcceptance(t, db, roles, firm, other);
  await checkMemberAccess(t, db, roles, members);
  await checkAttributionAndIsolation(t, db, roles, members.first, other);
  await checkRaces(t, db, roles, firm);
  await checkLifecycle(t, db, roles, members, other);
  await checkAdministrator(t, db, roles, firm);
}

export { checkMemberData };
