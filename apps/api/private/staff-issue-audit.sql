-- Pending, separate audit owner. Preserve the onboarding-only event contract.
BEGIN;
CREATE TABLE protected_audit.staff_issuance (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid,
  actor_id uuid,
  verified_email text,
  actor_role text,
  invitation_id uuid,
  reason text CHECK (reason IN ('authority','conflict','recipient_or_request')),
  outcome text NOT NULL CHECK (outcome IN ('created','replayed','denied','sent','failed','unknown')),
  CHECK ((outcome = 'denied') = (reason IS NOT NULL)),
  CHECK ((outcome = 'denied') = (invitation_id IS NULL)),
  CHECK (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4
    OR (outcome = 'denied' AND num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0))
);
REVOKE ALL ON protected_audit.staff_issuance FROM PUBLIC;

CREATE FUNCTION protected_audit.record_staff_issue(firm uuid, actor uuid, offer uuid, result text, category text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF actor IS NULL AND firm IS NULL AND offer IS NULL AND result = 'denied' THEN
    INSERT INTO protected_audit.staff_issuance (outcome, reason) VALUES ('denied', category);
    RETURN;
  END IF;
  -- Delivery is a system observation. Keep the original issuing actor snapshot.
  IF result IN ('sent','failed','unknown') THEN
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, invitation_id, outcome)
    SELECT organization_id, actor_id, verified_email, actor_role, invitation_id, result
      FROM protected_audit.staff_issuance WHERE invitation_id = offer AND organization_id = firm
        AND actor_id = actor AND outcome = 'created';
  ELSE
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, invitation_id, outcome, reason)
    SELECT m.organization_id, m.id, p.verified_email, m.role, offer, result, category
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      WHERE m.organization_id = firm AND m.id = actor AND m.active
        AND (m.role = 'administrator' OR (result = 'denied' AND m.role = 'member'))
        AND (offer IS NULL OR EXISTS (SELECT FROM firm_access.staff_invitations i
          WHERE i.id = offer AND i.organization_id = firm AND i.issuer_id = actor));
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff issuance evidence unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text) FROM PUBLIC;
COMMIT;
