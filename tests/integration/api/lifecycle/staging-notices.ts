import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { command, type ServerFixture } from '../../fixtures/access/lifecycle.ts';

async function stagingNotices(t: TestContext, fixture: ServerFixture) {
  await fixture.restart(undefined, true);
  try {
    for (const outcome of ['accepted', 'unknown']) {
      const { admin, backup } = await fixture.team();
      const target = await fixture.find(admin, backup);
      const change = command(target, 'suspend', await fixture.sign(admin));
      const failed = outcome === 'unknown';
      if (failed) await fixture.db.query(
        'ALTER TABLE protected_audit.membership_notices ADD CONSTRAINT reject_notice CHECK (false) NOT VALID');
      try {
        const response = await fixture.change(admin, change);
        assert.equal(response.status, 200, 'staging notices / committed suspension with ' + outcome + ' receipt');
        await t.test('staging notices / report ' + outcome, () =>
          assert.equal(fixture.events.at(-1), 'membership.notice.' + outcome));
        const receipt = await fixture.db.query(`SELECT n.outcome FROM protected_audit.membership_effects e
          JOIN protected_audit.membership_notices n USING (receipt_id) WHERE e.target_id=$1`, [backup.member]);
        await t.test('staging notices / protected evidence when ' + outcome, () =>
          assert.deepEqual(receipt.rows, failed ? [] : [{ outcome: 'accepted' }]));
      } finally {
        if (failed) await fixture.db.query('ALTER TABLE protected_audit.membership_notices DROP CONSTRAINT reject_notice');
      }
    }
  } finally {
    await fixture.restart();
  }
}

export { stagingNotices };
