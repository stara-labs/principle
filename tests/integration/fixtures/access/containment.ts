import { beginRestoration, hold, seal } from './restoration.ts';
import assert from 'node:assert/strict';
import type { ServerFixture } from './lifecycle.ts';

async function containmentFixture(server: ServerFixture) {
  async function createTeam() {
    const { admin, backup } = await server.team();
    return { admin, backup, member: await server.staff(admin, 'Taylor') };
  }
  const affected = await createTeam();
  const control = await createTeam();
  const firm = affected.admin.firm;
  assert.ok(firm !== control.admin.firm, 'containment / distinct organizations required');
  const pairs = [
    { label: 'administrator', actor: affected.admin, otherFirmActor: control.admin },
    { label: 'second administrator', actor: affected.backup, otherFirmActor: control.backup },
    { label: 'member', actor: affected.member, otherFirmActor: control.member },
  ] as const;
  for (const { label, actor, otherFirmActor } of pairs) {
    assert.ok(actor.subject === otherFirmActor.subject && actor.email === otherFirmActor.email && actor.tenant !== otherFirmActor.tenant,
      'containment / matching ' + label + ' in distinct tenants required');
  }

  // The disposable owner changes only the firm just created here. This
  // exercises the existing trigger, never an operator grant or case approval.
  async function setActive(active: boolean) {
    if (!active) return hold(server.db, firm);
    const restoration = await beginRestoration(server.db, firm);
    assert.equal(await seal(server.db, firm, restoration), true, 'containment / restoration cutoff committed');
  }
  return { pairs, firm, setActive, affected, control };
}

export { containmentFixture };
