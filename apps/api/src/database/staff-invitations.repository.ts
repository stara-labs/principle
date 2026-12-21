import type { Pool } from 'pg';
import { identifier } from './identifier.ts';

type Delivery = 'sent' | 'failed' | 'unknown';
type Status = Readonly<{ reference: string; expiresAt: Date; delivery: Delivery }>;
type Offer = Status & { email: string };
type SendAction =
  | { operation: 'issue'; target: null; email: string }
  | { operation: 'resend'; target: string; email: null }
  | { operation: 'correct'; target: string; email: string };
type Action = SendAction | { operation: 'cancel'; target: string; email: null };
type Dispatch = { address: string; attempt: string; correlation: string };
type Row = Record<string, unknown>;

function delivery(value: unknown): value is Delivery {
  return value === 'sent' || value === 'failed' || value === 'unknown';
}

function status(row: Row): Status | null {
  const { reference, expires_at: expiresAt, delivery: outcome } = row;
  if (!identifier(reference) || !(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) ||
      !delivery(outcome)) return null;
  return { reference, expiresAt, delivery: outcome };
}

function address(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^@\s\0]+@[^@\s\0]+$/.test(value);
}

// Pass null for malformed identifiers so the protected command can audit a denial.
function commandId(value: unknown) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : null;
  return identifier(normalized) ? normalized : null;
}

// The function returns one left-join row for an authorized empty list.
function emptyListRow(row: Row) {
  return row.reference === null && row.email === null && row.expires_at === null && row.delivery === null;
}

function pendingOffers(rows: Row[]) {
  const firm = rows[0]?.firm;
  if (!identifier(firm)) return null;
  const offers: Offer[] = [];
  if (rows.length === 1 && emptyListRow(rows[0])) return { firm, offers };
  const seen = new Set<string>();
  for (const row of rows) {
    const offer = status(row);
    if (row.firm !== firm || !offer || seen.has(offer.reference) || !address(row.email)) return null;
    seen.add(offer.reference);
    offers.push({ ...offer, email: row.email });
  }
  return { firm, offers };
}

function dispatchFor(row: Row, action: SendAction): Dispatch | null {
  if (!identifier(row.dispatch) || !identifier(row.correlation) || !address(row.address)) return null;
  if (action.operation !== 'resend' && row.address !== action.email) return null;
  return { address: row.address, attempt: row.dispatch, correlation: row.correlation };
}

// Use the existing protected denial path without forwarding a claimed firm,
// address or invitation. No operation can match a NULL organization.
async function recordInvitationDenial(issuer: Pool, digest: Buffer, operation: Action['operation'] | 'check') {
  if (operation === 'check') {
    // A non-null target selects check rather than list. No UUID matches it.
    await issuer.query("SELECT FROM firm_access.pending_staff($1, '', '')", [digest]);
    return;
  }
  await issuer.query('SELECT FROM firm_access.staff_action($1,NULL,NULL,$2,NULL,NULL)', [digest, operation]);
}

function deliveryDestination(rows: Row[], address: string, reference: string) {
  if (rows.length !== 1) return null;
  const { firm, tenant, email } = rows[0];
  if (!identifier(firm) || !identifier(reference) || rows[0].reference !== reference || email !== address) return null;
  // Only a committed, matching dispatch may omit a link when member entry is off.
  if (tenant !== null && (typeof tenant !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(tenant))) return null;
  return { firm, tenant };
}

// Every operation goes through the same protected statement, including malformed
// requests. Never expose a dispatch until the database confirms the commit.
async function executeStaffAction(issuer: Pool, digest: Buffer | null, firm: string, requestId: string, action: Action) {
  const { operation, target, email } = action;
  const recipient = typeof email === 'string' && email.length <= 254 && !email.includes('\0') ? email : null;
  const targetId = commandId(target);
  const organization = commandId(firm);
  const request = commandId(requestId);
  const { rows } = await issuer.query<Row>(`
    SELECT reference, expires_at, delivery, dispatch, address, correlation
    FROM firm_access.staff_action($1,$2,$3,$4,$5,$6)`,
    [digest, organization, request, operation, targetId, recipient]);
  if (rows.length !== 1 || !digest || !organization || !request ||
      (operation !== 'issue' && !targetId)) return null;
  const row = rows[0];
  const withheld = row.dispatch === null && row.address === null && row.correlation === null;
  return { row, targetId, withheld };
}

function staffIssuer(issuer: Pool) {
  return {
    async list(digest: Buffer, scope: 'all' | readonly string[]) {
      // Keep the original all-firm read compatible with the staff-only profile.
      // A scoped deployment requires 008 and must never fall back to that read.
      const { rows } = scope === 'all'
        ? await issuer.query<Row>(
          'SELECT firm, reference, email, expires_at, delivery FROM firm_access.pending_staff($1)', [digest])
        : await issuer.query<Row>(
          'SELECT firm, reference, email, expires_at, delivery FROM firm_access.pending_staff($1,NULL,NULL,$2::uuid[])',
          [digest, scope]);
      return pendingOffers(rows);
    },

    // Only a still-valid, unobserved dispatch can supply a destination.
    async delivery(attempt: string, correlation: string, address: string, reference: string) {
      const { rows } = await issuer.query<Row>(
        'SELECT firm, reference, tenant, email FROM firm_access.staff_delivery($1,$2)', [attempt, correlation]);
      return deliveryDestination(rows, address, reference);
    },

    async check(digest: Buffer, firm: string, reference: string) {
      const { rows } = await issuer.query<Row>(
        'SELECT firm, reference, delivery, recovery FROM firm_access.pending_staff($1,$2,$3)',
        [digest, firm.includes('\0') ? '' : firm, reference.includes('\0') ? '' : reference]);
      if (rows.length !== 1) return null;
      const row = rows[0];
      if (!identifier(firm) || row.firm !== firm || !identifier(reference) || row.reference !== reference ||
          !delivery(row.delivery) || !identifier(row.recovery)) return null;
      return { firm, delivery: row.delivery, recovery: row.recovery };
    },

    async cancel(digest: Buffer | null, firm: string, requestId: string, target: string) {
      const receipt = await executeStaffAction(issuer, digest, firm, requestId, { operation: 'cancel', target, email: null });
      if (!receipt) return null;
      const { row, targetId, withheld } = receipt;
      return withheld && row.reference === targetId && row.delivery === null ? true : null;
    },

    async prepareSend(digest: Buffer | null, firm: string, requestId: string,
      action: SendAction): Promise<{ status: Status; dispatch: Dispatch | null } | null> {
      const receipt = await executeStaffAction(issuer, digest, firm, requestId, action);
      if (!receipt) return null;
      const { row, targetId, withheld } = receipt;
      const { operation } = action;
      const offer = status(row);
      if (!offer || (operation === 'resend' && offer.reference !== targetId) ||
          (operation === 'correct' && offer.reference === targetId)) return null;
      if (withheld) return { status: offer, dispatch: null };
      if (offer.delivery !== 'unknown') return null;
      const dispatch = dispatchFor(row, action);
      return dispatch ? { status: offer, dispatch } : null;
    },
  };
}

// Only the observer login can record or reconcile a delivery. It cannot issue one.
function staffObserver(observer: Pool) {
  return {
    async finish(attempt: string, outcome: Delivery) {
      const { rows } = await observer.query<{ outcome: unknown }>(
        'SELECT firm_access.finish_staff_send($1,$2) AS outcome', [attempt, outcome]);
      return rows.length === 1 && rows[0].outcome === outcome ? outcome : null;
    },
    async confirm(attempt: string, correlation: string) {
      const { rows } = await observer.query<{ outcome: unknown }>(
        "SELECT firm_access.finish_staff_send($1,'sent',$2) AS outcome", [attempt, correlation]);
      return rows.length === 1 && rows[0].outcome === 'sent';
    },
    async reconcile(firm: string, requestId: string) {
      const { rows } = await observer.query<Row>(
        'SELECT reference, expires_at, delivery FROM firm_access.reconcile_staff_send($1,$2)', [firm, requestId]);
      return rows.length === 1 ? status(rows[0]) : null;
    },
  };
}

export { recordInvitationDenial, staffIssuer, staffObserver };
export type { Delivery, SendAction, Status };
