import type { Pool } from 'pg';
import { loadStatements } from './statements.ts';

const statements = await loadStatements('customer-access', 'accept-staff-handoff');

async function verifyCustomerLogin(pool: Pool, user: string) {
  const { rows: [state] } = await pool.query(statements['customer-access']);
  if (state?.valid !== true || state.configured !== true ||
      state.principal !== user || state.database !== 'principle_staging') {
    throw new Error('Customer login unavailable');
  }
}

async function acceptStaffHandoff(sender: Pool, email: string, reference: string, actionId: string) {
  const result = await sender.query(statements['accept-staff-handoff'], [actionId, reference, email]);
  return result.rows[0]?.accepted === true ? 'sent' : 'unknown';
}

export { acceptStaffHandoff, verifyCustomerLogin };
