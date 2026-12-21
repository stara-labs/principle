import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { issueStaffInvitation } from '../../../../apps/api/src/staff-issue.ts';
import type { Session } from '../access/request-reader.ts';

async function installIssuer(db: pg.Pool, connection: string) {
  const sender = new URL(connection);
  sender.username = 'staff_sender';
  sender.password = randomUUID();
  const issuer = new URL(connection);
  const observer = new URL(connection);
  issuer.username = 'staff_issuer';
  observer.username = 'staff_observer';
  issuer.password = randomUUID();
  observer.password = randomUUID();
  const load = (name: string) => readFile(new URL('../../../../deploy/database/migrations/003-staff-invitations/' + name, import.meta.url), 'utf8');
  const [issueSql, auditSql] = await Promise.all([load('staff-issue.sql'), load('staff-issue-audit.sql')]);
  await db.query(`
    SET ROLE access_owner;
    ${issueSql}
    RESET ROLE;
    GRANT SELECT (id, organization_id, actor_id, operation, target_id, invitation_id) ON firm_access.staff_actions TO audit_owner;
    SET ROLE audit_owner;
    ${auditSql}
    RESET ROLE;
    GRANT EXECUTE ON FUNCTION protected_audit.staff_failure(uuid,uuid,text,uuid,text) TO access_owner;
    CREATE ROLE staff_sender LOGIN PASSWORD '${sender.password}';
    GRANT USAGE ON SCHEMA firm_access TO staff_sender;
    GRANT EXECUTE ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text) TO staff_sender;
    CREATE ROLE staff_issuer LOGIN PASSWORD '${issuer.password}';
    CREATE ROLE staff_observer LOGIN PASSWORD '${observer.password}';
    GRANT USAGE ON SCHEMA firm_access TO staff_issuer, staff_observer;
    GRANT EXECUTE ON FUNCTION firm_access.staff_action(bytea,uuid,uuid,text,uuid,text) TO staff_issuer;
    GRANT EXECUTE ON FUNCTION firm_access.reconcile_staff_send(uuid,uuid) TO staff_observer;
    GRANT EXECUTE ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid) TO staff_observer;
  `);
  return { issuer, observer, sender };
}

function staffFixture(db: pg.Pool, app: pg.Pool, sink: pg.Pool, home: Session, otherFirm: Session) {
  const sent: string[] = [];
  const send = async (email: string, reference: string) => {
    sent.push(email);
    const committed = await db.query(`SELECT FROM firm_access.staff_invitations i
      JOIN protected_audit.staff_issuance e ON e.invitation_id = i.id
      WHERE i.id = $1 AND i.work_email = $2 AND EXISTS (SELECT FROM firm_access.staff_actions WHERE invitation_id = i.id AND delivery = 'unknown') AND e.outcome = 'created'`,
      [reference, email]);
    if (!committed.rowCount) throw new Error('missing commit');
    if (email.startsWith('lost.')) throw new Error('synthetic-private-detail');
    return email.startsWith('fail.') ? 'failed' as const : 'sent' as const;
  };
  const firm = home.organizationId;
  const address = 'Alex.Lee@firm.example';
  const issue = (id: string, email = address, target = firm, token = home.sessionToken) =>
    issueStaffInvitation(app, sink, send, token, target, id, email);
  const count = async () => (await db.query('SELECT FROM firm_access.staff_invitations')).rowCount;
  const policy = (minutes: number) => db.query(
    'UPDATE firm_access.organizations SET invitation_minutes = $1 WHERE id = $2', [minutes, firm]);
  return { db, app, sink, home, otherFirm, sent, send, firm, address, issue, count, policy };
}

type StaffFixture = ReturnType<typeof staffFixture>;

export { installIssuer, staffFixture };
export type { StaffFixture };
