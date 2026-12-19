import type pg from 'pg';

// Trusted synthetic sender only. A committed positive handoff is durable
// evidence of acceptance, never a claim of delivery to a real mailbox.
async function acceptStaffHandoff(sender: pg.Pool, email: string, reference: string, actionId: string) {
  try {
    const result = await sender.query('SELECT firm_access.accept_staff_handoff($1,$2,$3) AS accepted',
      [actionId, reference, email]);
    return result.rows[0]?.accepted === true ? 'sent' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export { acceptStaffHandoff };
