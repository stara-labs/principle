import type { Pool } from 'pg';
import type { verifiedAccount } from '../identity.ts';
import { rolloutFirms, type FirmEntitlement } from '../features.ts';
import { identifier } from './identifier.ts';

type Role = 'administrator' | 'member';
type Operation = 'suspend' | 'reactivate' | 'remove';
type Change = { target: string; version: string; role: Role; requestId: string; operation: Operation };
type Member = { id: string; name: string; email: string; status: 'active' | 'suspended' | 'removed'; role: Role; version: string };
type Observation = 'accepted' | 'failed' | 'unknown';
type Row = Record<string, unknown>;

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function directoryMember(row: Row, tenant: string): Member {
  const { member: id, label: name, email, member_role: role, standing: status, version } = row;
  if (row.tenant !== tenant || !identifier(id) || !identifier(version) ||
      !nonblank(name) || !nonblank(email)) {
    throw new Error('Invalid directory');
  }
  if (role !== 'administrator' && role !== 'member') throw new Error('Invalid directory');
  if (status !== 'active' && status !== 'suspended' && status !== 'removed') throw new Error('Invalid directory');
  return { id, name, email, role, status, version };
}

function confirmedChange(rows: Row[], operation: Operation, role: Role) {
  if (!rows.length) return null;
  const { outcome, notice, firm } = rows[0];
  if (rows.length !== 1 || (outcome !== 'changed' && outcome !== 'replayed')) throw new Error('Unconfirmed change');
  if (role === 'administrator' && outcome === 'changed') {
    if (!identifier(firm) || !identifier(notice)) throw new Error('Unconfirmed notice');
    return { outcome, notification: { firm, reference: notice, operation } };
  }
  if (notice !== null || firm !== null) throw new Error('Unexpected notice');
  return { outcome };
}

function memberships(manager: Pool, available: FirmEntitlement) {
  // The SQL command checks the session’s firm against this startup scope
  // before reading the directory, changing a target or returning a replay.
  const included = rolloutFirms(available);
  return {
    async ended(digest: Buffer) {
      const { rows } = await manager.query<{ ended: unknown }>(
        'SELECT firm_access.membership_ended($1) AS ended', [digest]);
      return rows.length === 1 && rows[0].ended === true;
    },

    async directory(digest: Buffer, actor: string) {
      const { rows } = await manager.query<Row>(
        'SELECT tenant, member, label, email, member_role, standing, version FROM firm_access.member_directory($1,$2,$3)',
        [digest, actor, included]);
      if (!rows.length) return null;
      const tenant = rows[0].tenant;
      if (typeof tenant !== 'string' || !/^[A-Za-z0-9-]+$/.test(tenant)) throw new Error('Invalid directory');
      const members: Member[] = [];
      const seen = new Set<string>();
      for (const row of rows) {
        const member = directoryMember(row, tenant);
        if (seen.has(member.id)) throw new Error('Invalid directory');
        seen.add(member.id);
        members.push(member);
      }
      if (!members.some(row => row.id === actor && row.role === 'administrator' && row.status === 'active')) {
        throw new Error('Invalid directory');
      }
      return { tenant, members };
    },

    async change(digest: Buffer, actor: string, command: Change, proof: Awaited<ReturnType<typeof verifiedAccount>>) {
      const { operation, role, target, requestId, version } = command;
      const { rows } = await manager.query<Row>(
        'SELECT outcome, notice, firm FROM firm_access.change_membership($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
        [digest, actor, target, version, role, requestId, operation,
          proof?.issuer, proof?.tenant, proof?.subject, proof?.email, proof?.authenticatedAt, proof?.exp, included]);
      return confirmedChange(rows, operation, role);
    },
  };
}

async function observeNotice(observer: Pool, reference: string, outcome: Observation) {
  const { rows } = await observer.query<{ recorded: unknown }>(
    'SELECT protected_audit.observe_membership_notice($1,$2) AS recorded', [reference, outcome]);
  return rows.length === 1 && rows[0].recorded === true;
}

export { memberships, observeNotice };
export type { Change, Observation, Operation };
