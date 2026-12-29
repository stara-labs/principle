import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Dispatch, Sender } from '../../../../apps/operator/server/operator-panel.ts';
import { operatorFixture } from './panel.ts';

type Login = (name: string) => Promise<pg.Pool>;

// Only the disposable owner can supply the allowlist and evidence that a
// named operator verified the exact recipient through the existing contact.
async function operatorRoles(db: pg.Pool, login: Login) {
  const operator = await login('principle_staging_operator_primary');
  const observer = await login('initial_observer');
  const actor = randomUUID();
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO principle_staging_operator_primary, initial_observer;
    GRANT EXECUTE ON FUNCTION firm_access.operator_binding(uuid,text), firm_access.operator_queue(bytea),
      firm_access.pending_verifications(bytea), firm_access.confirm_recipient(bytea,uuid,uuid,text),
      firm_access.panel_issue(bytea,uuid,uuid,text,text) TO principle_staging_operator_primary;
    GRANT EXECUTE ON FUNCTION firm_access.observe_initial(uuid,text) TO initial_observer`);
  await db.query(`INSERT INTO firm_access.operators VALUES
    ('principle_staging_operator_primary'::regrole, 'principle_staging_operator_primary', $1, 'Synthetic Operator', 'operator@example.test')`, [actor]);

  return { operator, observer, actor, ...verifiedAssignments(db, actor) };
}

// Supply verified test assignments without creating another session or
// changing the permissions of a login that already went through MFA.
function verifiedAssignments(db: pg.Pool, actor: string) {
  async function approve(email: string, partner: string = randomUUID(), replaces?: string) {
    const approval = randomUUID();
    if (replaces) await db.query('UPDATE firm_access.approvals SET retired = true WHERE partner_id = $1 AND NOT retired', [partner]);
    await db.query(`INSERT INTO firm_access.approvals(id, partner_id, administrator_name, work_email, replaces)
      VALUES ($1,$2,'Synthetic Administrator',$3,$4)`, [approval, partner, email, replaces]);
    return { approval, partner };
  }

  async function verify(approval: string, name = 'Synthetic Firm') {
    await db.query(`INSERT INTO firm_access.initial_checks VALUES
      ($1,$2,gen_random_uuid(),clock_timestamp(),'existing_contact_confirmed',$3,clock_timestamp(),clock_timestamp()+interval '5 minutes')`, [approval, actor, name]);
  }
  return { approve, verify };
}

type OperatorRoles = Awaited<ReturnType<typeof operatorRoles>>;

async function initialInvitations(db: pg.Pool, roles: OperatorRoles) {
  const { operator, observer, approve, verify } = roles;
  const mail: Dispatch[] = [];
  const send: Sender = async dispatch => {
    mail.push(dispatch);
    return { attempt: dispatch.attempt, verdict: 'accepted' };
  };
  const panel = await operatorFixture(db, operator, observer, roles.actor);
  const issue = (id: string, sender: Sender = send) => panel.submit(id, sender);
  return { operator, observer, actor: roles.actor, approve, verify, send, mail, panel, issue };
}

type InitialInvitations = Awaited<ReturnType<typeof initialInvitations>>;
export { initialInvitations, operatorRoles, verifiedAssignments };
export type { InitialInvitations, Login, OperatorRoles };
