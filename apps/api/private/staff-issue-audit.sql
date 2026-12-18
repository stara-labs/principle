-- Pending, separate audit owner. Preserve the onboarding-only event contract.
BEGIN;
CREATE TABLE protected_audit.staff_issuance (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid,
  actor_id uuid,
  verified_email text,
  actor_role text,
  operation text NOT NULL CHECK (operation IN ('issue','resend','cancel','correct')),
  action_id uuid,
  target_id uuid,
  invitation_id uuid,
  reason text CHECK (reason IN ('authority','conflict','recipient_or_request')),
  outcome text NOT NULL CHECK (outcome IN ('created','cancelled','corrected','resend_requested','replayed','denied','sent','failed','unknown')),
  CHECK ((outcome = 'denied') = (action_id IS NULL)),
  CHECK ((outcome = 'denied') = (reason IS NOT NULL)),
  CHECK ((outcome = 'denied') = (invitation_id IS NULL)),
  CHECK (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4
    OR (outcome = 'denied' AND num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0))
);
REVOKE ALL ON protected_audit.staff_issuance FROM PUBLIC;

-- A confirmation is evidence about the original unknown receipt. Preserve
-- the restricted actor snapshot there without duplicating any address here.
CREATE TABLE protected_audit.staff_send_confirmations (
  unknown_receipt_id uuid PRIMARY KEY REFERENCES protected_audit.staff_issuance (receipt_id),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON protected_audit.staff_send_confirmations FROM PUBLIC;

CREATE FUNCTION protected_audit.record_staff_issue(firm uuid, actor uuid, action_key uuid,
  op text, result text, category text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF actor IS NULL AND firm IS NULL AND action_key IS NULL AND result = 'denied' THEN
    INSERT INTO protected_audit.staff_issuance (operation, outcome, reason) VALUES (op, 'denied', category);
    RETURN;
  END IF;
  -- Bind observations to the initiating action, even after cancellation or a role change.
  IF result = 'confirmed_sent' THEN
    INSERT INTO protected_audit.staff_send_confirmations (unknown_receipt_id)
    SELECT receipt_id FROM protected_audit.staff_issuance WHERE action_id = action_key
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
