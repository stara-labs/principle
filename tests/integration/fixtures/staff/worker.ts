import { acceptStaffHandoff } from './handoff.ts';
import assert from 'node:assert/strict';
import pg from 'pg';
import { issueStaffInvitation, reconcileStaffSend } from '../../../../apps/api/src/staff-issue.ts';

type Context = { firm: string; request: string; observer: string };
type Dispatch = Context & { issuer: string; sender: string; token: string; email: string; acknowledge: boolean };

function pool(connectionString: string, role: string) {
  const url = new URL(connectionString);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/principle_integration');
  assert.equal(url.username, role);
  assert.equal(url.search, '');
  return new pg.Pool({ connectionString });
}

process.once('message', async (job: Context | Dispatch) => {
  const observer = pool(job.observer, 'staff_observer');
  if ('issuer' in job) {
    await issueStaffInvitation(pool(job.issuer, 'staff_issuer'), observer, async (email, ref, id) => {
      assert.equal(email, job.email);
      if (job.acknowledge) {
        assert.equal(await acceptStaffHandoff(pool(job.sender, 'staff_sender'), email, ref, id), 'sent');
      }
      // Lose the entire process before returning any result to the observer.
      process.exit(77);
    }, job.token, job.firm, job.request, job.email);
    process.exit(1);
  }
  const result = await reconcileStaffSend(observer, job.firm, job.request);
  await observer.end();
  assert(process.send);
  process.send(result, () => {
    assert(process.disconnect);
    process.disconnect();
  });
});
