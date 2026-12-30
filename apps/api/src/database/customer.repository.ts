import type { Pool } from 'pg';
import { loadStatements } from './statements.ts';

const statements = await loadStatements('customer-access', 'customer-principal', 'customer-bindings', 'accept-staff-handoff');

async function verifyCustomerLogin(pool: Pool, user: string) {
  const { rows: [state] } = await pool.query(statements['customer-principal']);
  if (state?.principal !== user || state.database !== 'principle_staging') {
    throw new Error('Customer login unavailable');
  }
}

async function verifyCustomerBindings(verifier: Pool, project: string, firms: { id: string; tenant: string }[]) {
  // One catalog read covers every principal after all seven have logged in.
  await verifier.query(statements['customer-access']);
  const { rows } = await verifier.query(statements['customer-bindings'], [
    firms.map(firm => firm.id), project, firms.map(firm => firm.tenant),
  ]);
  if (rows.length !== 1 || rows[0].verified !== true) throw new Error('Customer binding unavailable');
}

async function acceptStaffHandoff(sender: Pool, email: string, reference: string, actionId: string) {
  const result = await sender.query(statements['accept-staff-handoff'], [actionId, reference, email]);
  return result.rows[0]?.accepted === true ? 'sent' : 'unknown';
}

export { acceptStaffHandoff, verifyCustomerBindings, verifyCustomerLogin };
