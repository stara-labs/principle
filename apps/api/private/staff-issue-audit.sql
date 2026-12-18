-- Pending, separate audit owner. Preserve the onboarding-only event contract.
BEGIN;
CREATE TABLE protected_audit.staff_issuance (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid,
  actor_id uuid,
  verified_email text,
  actor_role text,
  operation text NOT NULL CHECK (operation IN ('issue','resend','cancel','correct','list','check')),
  action_id uuid,
  -- The linked receipt can expire independently. Preserve the same snapshot.
  unknown_receipt_id uuid UNIQUE,
  target_id uuid,
  invitation_id uuid,
  reason text CHECK (reason IN ('authority','conflict','recipient_or_request')),
  outcome text NOT NULL CHECK (outcome IN ('created','cancelled','corrected','resend_requested','replayed','denied','sent','failed','unknown','confirmed_sent','expired')),
  CHECK ((outcome = 'confirmed_sent') = (unknown_receipt_id IS NOT NULL)),
  CHECK ((outcome = 'denied') = (action_id IS NULL)),
  CHECK ((outcome = 'denied') = (reason IS NOT NULL)),
  CHECK ((outcome = 'denied') = (invitation_id IS NULL)),
  CHECK (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4
    OR (outcome = 'denied' AND num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0))
);
CREATE UNIQUE INDEX one_staff_expiry ON protected_audit.staff_issuance (invitation_id) WHERE outcome = 'expired';
REVOKE ALL ON protected_audit.staff_issuance FROM PUBLIC;

-- Write outside the rolled-back action subtransaction. No exception text,
-- claimed scope, recipient or dispatch handle enters the protected store.
CREATE TABLE protected_audit.staff_failures (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid,
  actor_id uuid,
  verified_email text,
  actor_role text,
  operation text NOT NULL CHECK (operation IN ('issue','resend','cancel','correct','list','check')),
  stage text NOT NULL CHECK (stage IN ('command','denial','observation')),
  action_id uuid,
  CHECK ((stage = 'observation') = (action_id IS NOT NULL)),
  CHECK (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4
    OR (stage = 'denial' AND num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0))
);
REVOKE ALL ON protected_audit.staff_failures FROM PUBLIC;

CREATE FUNCTION protected_audit.staff_failure(firm uuid, actor uuid, op text, action_key uuid, phase text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF phase = 'observation' THEN
    INSERT INTO protected_audit.staff_failures
      (organization_id, actor_id, verified_email, actor_role, operation, stage, action_id)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, phase, action_id
      FROM protected_audit.staff_issuance WHERE action_id = action_key AND organization_id = firm
        AND actor_id = actor AND operation = op AND outcome IN ('created','corrected','resend_requested');
  ELSIF phase = 'denial' AND actor IS NULL AND firm IS NULL THEN
    INSERT INTO protected_audit.staff_failures (operation, stage) VALUES (op, phase);
  ELSE
    INSERT INTO protected_audit.staff_failures
      (organization_id, actor_id, verified_email, actor_role, operation, stage)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, phase
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      WHERE m.organization_id = firm AND m.id = actor AND m.active;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff failure evidence unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.staff_failure(uuid,uuid,text,uuid,text) FROM PUBLIC;

CREATE FUNCTION protected_audit.record_staff_issue(firm uuid, actor uuid, action_key uuid,
  op text, result text, category text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF actor IS NULL AND firm IS NULL AND action_key IS NULL AND result = 'denied' THEN
    INSERT INTO protected_audit.staff_issuance (operation, outcome, reason) VALUES (op, 'denied', category);
    RETURN;
  END IF;
  -- Bind observations to the initiating action, even after cancellation or a role change.
  IF result = 'expired' THEN
    -- The action ID identifies the original issuance. The snapshot belongs
    -- to the current administrator who encountered the expired invitation.
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, invitation_id, outcome)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, d.id, d.invitation_id, result
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      JOIN firm_access.staff_actions d ON d.organization_id = m.organization_id
        AND d.id = action_key AND d.operation IN ('issue','correct')
      WHERE m.organization_id = firm AND m.id = actor AND m.active AND m.role = 'administrator'
      ON CONFLICT (invitation_id) WHERE outcome = 'expired' DO NOTHING;
    IF NOT FOUND AND NOT EXISTS (SELECT FROM protected_audit.staff_issuance
      WHERE organization_id = firm AND action_id = action_key AND outcome = 'expired') THEN
      RAISE EXCEPTION 'staff expiry evidence unavailable';
    END IF;
    RETURN;
  ELSIF result = 'confirmed_sent' THEN
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id,
       invitation_id, outcome, unknown_receipt_id)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id,
      invitation_id, result, receipt_id FROM protected_audit.staff_issuance WHERE action_id = action_key
      AND organization_id = firm AND actor_id = actor AND operation = op AND outcome = 'unknown';
  ELSIF result IN ('sent','failed','unknown') THEN
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, outcome)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, result
      FROM protected_audit.staff_issuance WHERE action_id = action_key AND organization_id = firm
        AND actor_id = actor AND operation = op AND outcome IN ('created','corrected','resend_requested');
  ELSE
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, outcome, reason)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, d.id, d.target_id, d.invitation_id, result, category
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      LEFT JOIN firm_access.staff_actions d ON d.id = action_key AND d.organization_id = firm
        AND d.actor_id = actor AND d.operation = op
      WHERE m.organization_id = firm AND m.id = actor AND m.active
        AND (m.role = 'administrator' OR (result = 'denied' AND m.role = 'member'))
        AND d.id IS NOT DISTINCT FROM action_key;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff issuance evidence unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
COMMIT;
