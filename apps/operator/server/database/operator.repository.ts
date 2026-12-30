import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

const files = ['directory', 'principal', 'observer', 'binding', 'queue', 'confirm-recipient',
  'test-firm-access', 'prepare-test-firm', 'features', 'set-feature', 'issue', 'receive', 'observe'] as const;
type Statement = typeof files[number];
let pending: Promise<Readonly<Record<Statement, string>>> | undefined;

async function loadStatements() {
  const definitions = await Promise.all(files.map(async name => {
    const sql = (await readFile(new URL(name + '.sql', import.meta.url), 'utf8')).trim();
    requireValid(sql);
    return [name, sql] as const;
  }));
  return Object.freeze(Object.fromEntries(definitions)) as Readonly<Record<Statement, string>>;
}

// Keep file errors inside the service's bounded startup handler. The first
// call reads every fixed statement alongside the operator configuration.
function statements() {
  return pending ??= loadStatements();
}

type Delivery = 'unknown' | 'accepted' | 'failed';
type Dispatch = Readonly<{ address: string; firm: string; invitation: string; attempt: string; expiresAt: Date }>;
type Observation = Readonly<{ attempt: string; verdict: Exclude<Delivery, 'unknown'> }>;
type Confirmation = { digest: Buffer; evidence: string; email: string; reason: string };

const featureNames = ['staffInvitations', 'memberEntry', 'membershipManagement'] as const;
type Feature = typeof featureNames[number];
type FeatureChange = {
  firm: string;
  feature: Feature;
  enabled: boolean;
  expected: string | null;
  reason: 'approved_rollout' | 'support_request' | 'incident_response';
};

function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Error('Operator configuration unavailable');
}

// Validate every statement before opening any pools.
async function loadPrivilegeChecks() {
  const { principal, observer } = await statements();
  return {
    async verifyPrincipal(db: Pool, actor: string, email: string) {
      const { rows } = await db.query(principal, [actor, email]);
      requireValid(rows.length === 1 && rows[0].valid === true);
    },
    async verifyObserver(db: Pool) {
      const { rows } = await db.query(observer);
      requireValid(rows.length === 1 && rows[0].valid === true);
    },
  };
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
}

function date(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function delivery(value: unknown): value is Delivery {
  return value === 'unknown' || value === 'accepted' || value === 'failed';
}

// Before first issue, an approval can have no associated offer or delivery.
function offerStatus(row: Record<string, unknown>) {
  const { firm, expiry, delivery: status, reference } = row;
  requireValid((firm === null || uuid(firm)) && (expiry === null || date(expiry)) &&
    (status === null || delivery(status)) && (reference === null || uuid(reference)));
  return { firm, expiry, delivery: status, reference };
}

function queueItem(row: Record<string, unknown>) {
  const { approval, evidence, organization, recipient, email, replacement, until_at: until, sampled } = row;
  const request = row.request_id;
  requireValid(uuid(approval) && typeof organization === 'string' &&
    typeof recipient === 'string' && typeof email === 'string' && typeof replacement === 'boolean');
  // This service is staging-only. Older, already verified approvals must
  // satisfy the same delivery boundary before they are shown or selected.
  requireValid(/^[^@]+@example\.test$/.test(email));
  const offer = offerStatus(row);
  requireValid(date(until) && date(sampled));
  const item = { approval, organization, recipient, email, replacement, ...offer,
    until, remaining: until.getTime() - sampled.getTime() };
  if (request === null) {
    requireValid(uuid(evidence));
    return { ...item, evidence, request: null };
  }
  requireValid(uuid(request) && evidence === null);
  requireValid(!offer.delivery && !offer.reference && !offer.expiry && replacement === Boolean(offer.firm));
  return { ...item, request, evidence: null };
}

function issuance(row: Record<string, unknown>, confirmedEmail: string) {
  const { reference, expires_at: expiresAt, status, attempt, address, firm, invitation } = row;
  if (!uuid(firm) || !uuid(reference) || !date(expiresAt) || !delivery(status)) return null;
  const receipt = { firm, reference, expiresAt, status };

  // A replay returns the committed receipt without permission to send again.
  if (attempt === null && address === null && invitation === null) return { receipt, dispatch: null };
  if (status !== 'unknown' || !uuid(attempt) || !uuid(invitation) || address !== confirmedEmail) return null;
  return { receipt, dispatch: { address, firm, invitation, attempt, expiresAt } };
}

function featureName(value: unknown): value is Feature {
  return featureNames.some(name => name === value);
}

function featureRow(row: Record<string, unknown>) {
  const { firm, label, feature, released, enabled, version } = row;
  requireValid(uuid(firm) && typeof label === 'string' && label.trim() && featureName(feature));
  requireValid(typeof released === 'boolean' && typeof enabled === 'boolean');
  requireValid(version === null || uuid(version));
  requireValid(!enabled || (released && version !== null));
  return { firm, label, feature, released, enabled, version };
}

// An omitted or duplicate state could present a misleading decision to the operator.
function firmFeatures(rows: Record<string, unknown>[]) {
  const firms = new Map<string, { label: string; seen: Set<Feature> }>();
  const items = rows.map(featureRow);
  for (const { firm, label, feature } of items) {
    const group = firms.get(firm) ?? { label, seen: new Set<Feature>() };
    requireValid(group.label === label && !group.seen.has(feature));
    group.seen.add(feature);
    firms.set(firm, group);
  }
  for (const group of firms.values()) requireValid(group.seen.size === featureNames.length);
  return items;
}

// Bound to the individual login selected by the signed identity, never the observer.
function operatorAccess(db: Pool) {
  return {
    async directoryMatches(subject: string, actor: string, email: string) {
      const { directory } = await statements();
      const { rows } = await db.query(directory, [subject, email]);
      const binding = rows[0]?.binding;
      return rows.length === 1 && binding?.actor === actor && binding.email === email && binding.subject === subject;
    },
    async isBound(actor: string, email: string) {
      const { binding } = await statements();
      const { rows } = await db.query(binding, [actor, email]);
      return rows.length === 1 && rows[0].valid === true;
    },
    async queue(digest: Buffer) {
      const { queue } = await statements();
      const { rows } = await db.query<Record<string, unknown>>(queue, [digest]);
      return rows.map(queueItem);
    },
    async canPrepareTestFirm() {
      const { 'test-firm-access': access } = await statements();
      const { rows } = await db.query<{ allowed: unknown }>(access);
      return rows.length === 1 && rows[0].allowed === true;
    },
    async prepareTestFirm(digest: Buffer, label: string) {
      const { 'prepare-test-firm': prepare } = await statements();
      const { rows } = await db.query<{ prepared: unknown }>(prepare, [digest, label]);
      requireValid(rows.length === 1 && typeof rows[0].prepared === 'boolean');
      return rows[0].prepared;
    },
    async confirmRecipient(digest: Buffer, approval: string, request: string, email: string) {
      const { 'confirm-recipient': confirm } = await statements();
      const { rows } = await db.query<{ recorded: unknown }>(confirm, [digest, approval, request, email]);
      requireValid(rows.length === 1 && typeof rows[0].recorded === 'boolean');
      return rows[0].recorded;
    },
    async features(digest: Buffer) {
      const { features } = await statements();
      const { rows } = await db.query<Record<string, unknown>>(features, [digest]);
      return firmFeatures(rows);
    },
    async setFeature(digest: Buffer, change: FeatureChange) {
      const { firm, feature, enabled, expected, reason } = change;
      const { 'set-feature': setFeature } = await statements();
      const { rows } = await db.query<{ changed: unknown }>(
        setFeature,
        [digest, firm, feature, enabled, expected, reason]);
      requireValid(rows.length === 1 && typeof rows[0].changed === 'boolean');
      return rows[0].changed;
    },
    // A fresh autocommit statement seals the receipt before any external handoff.
    async issue(approval: string, panel: Confirmation) {
      const { issue } = await statements();
      const { rows } = await db.query<Record<string, unknown>>(issue,
        [panel.digest, uuid(approval) ? approval : null, panel.evidence, panel.email, panel.reason]);
      if (rows.length !== 1) return null;
      return issuance(rows[0], panel.email);
    },
  };
}

function deliveryAccess(observer: Pool) {
  return {
    async receive(offer: Dispatch) {
      const { receive } = await statements();
      const { rows } = await observer.query(receive,
        [offer.attempt, offer.firm, offer.invitation, offer.address]);
      return rows.length === 1 && rows[0].accepted === true;
    },
    async observe(evidence: Observation) {
      const { observe } = await statements();
      const { rows } = await observer.query(observe,
        [evidence.attempt, evidence.verdict]);
      return rows.length === 1 && rows[0].confirmed === true;
    },
  };
}

type OperatorAccess = ReturnType<typeof operatorAccess>;
type DeliveryAccess = ReturnType<typeof deliveryAccess>;

export { deliveryAccess, featureName, loadPrivilegeChecks, operatorAccess, uuid };
export type { Confirmation, DeliveryAccess, Dispatch, FeatureChange, Observation, OperatorAccess };
