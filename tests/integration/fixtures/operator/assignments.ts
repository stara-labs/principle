import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

function approvalRequest(actor: string, email: string, organization: string) {
  return {
    actor, email, organization, approval: randomUUID(), partner: randomUUID(), request: randomUUID(),
    expires: new Date(Date.now() + 10 * 60_000), replaces: null as string | null,
  };
}

type Assignment = ReturnType<typeof approvalRequest>;

// Only the disposable cluster grants this fixture session-authorization control.
// The query itself runs inside the same role boundary as a reviewed list import.
async function asCustodian(admin: Pool, work: (client: PoolClient) => Promise<boolean>) {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL SESSION AUTHORIZATION principle_staging_migrator');
    await client.query('SET LOCAL ROLE principle_access_owner');
    const changed = await work(client);
    await client.query(changed ? 'COMMIT' : 'ROLLBACK');
    return changed;
  } finally {
    // Discard the connection on every path, including an aborted transaction.
    client.release(true);
  }
}

async function retire(client: PoolClient, approval: string) {
  const result = await client.query('SELECT firm_access.retire_synthetic($1) AS retired', [approval]);
  return result.rows[0]?.retired === true;
}

function retireAssignment(admin: Pool, approval: string) {
  return asCustodian(admin, client => retire(client, approval));
}

function submitAssignment(admin: Pool, item: Assignment, retiring?: string) {
  return asCustodian(admin, async client => {
    if (retiring && !await retire(client, retiring)) return false;
    const result = await client.query('SELECT firm_access.assign_synthetic($1,$2,$3,$4,$5,$6,$7,$8,$9) AS assigned',
      [item.approval, item.partner, item.request, item.actor, item.organization, 'Taylor Reed',
        item.email, item.expires, item.replaces]);
    return result.rows[0]?.assigned === true;
  });
}

async function assignSyntheticFirm(admin: Pool, actor: string, email: string, organization: string) {
  const assignment = approvalRequest(actor, email, organization);
  if (!await submitAssignment(admin, assignment)) throw new Error('Expected one approved synthetic firm');
  return assignment;
}

export { approvalRequest, assignSyntheticFirm, retireAssignment, submitAssignment };
