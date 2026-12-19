-- Trusted onboarding supplies these bindings after individual operator MFA
-- and recipient verification through the existing firm contact. Operators
-- cannot create or change approvals, evidence, addresses or time bounds.
SET LOCAL ROLE principle_access_owner;
CREATE TABLE firm_access.initial_checks (
  approval_id uuid PRIMARY KEY REFERENCES firm_access.approvals,
  actor_id uuid NOT NULL,
  evidence_id uuid NOT NULL UNIQUE,
  mfa_at timestamptz NOT NULL CHECK (isfinite(mfa_at)),
  verification text NOT NULL CHECK (verification = 'existing_contact_confirmed'),
  organization_name text NOT NULL CHECK (length(btrim(organization_name)) BETWEEN 1 AND 120),
  verified_at timestamptz NOT NULL CHECK (isfinite(verified_at)),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until > greatest(verified_at, mfa_at))
);
-- An approval may be retired, never edited in place after verification.
CREATE FUNCTION firm_access.keep_approved_recipient() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.retired OR NOT NEW.retired OR
    (NEW.id, NEW.partner_id, NEW.administrator_name, NEW.work_email, NEW.replaces)
    IS DISTINCT FROM (OLD.id, OLD.partner_id, OLD.administrator_name, OLD.work_email, OLD.replaces)
  THEN RAISE EXCEPTION 'replace approval instead'; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.keep_approved_recipient() FROM PUBLIC;
CREATE TRIGGER immutable_approval BEFORE UPDATE ON firm_access.approvals
  FOR EACH ROW EXECUTE FUNCTION firm_access.keep_approved_recipient();

CREATE TABLE firm_access.initial_handoffs (
  invitation_id uuid PRIMARY KEY REFERENCES firm_access.invitations,
  attempt uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  reference uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  delivery text NOT NULL DEFAULT 'unknown' CHECK (delivery IN ('unknown','accepted','failed'))
);
GRANT SELECT ON firm_access.initial_checks TO principle_audit_owner;
GRANT SELECT (invitation_id, reference, delivery), TRIGGER ON firm_access.initial_handoffs TO principle_audit_owner;

SET LOCAL ROLE principle_audit_owner;
-- Delivery observations follow the original receipt's retention and case holds.
CREATE TABLE protected_audit.initial_delivery (
  receipt_id uuid NOT NULL REFERENCES protected_audit.events ON DELETE CASCADE,
  reference uuid NOT NULL,
  evidence_id uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  lifetime_minutes integer NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('unknown','accepted','failed')),
  PRIMARY KEY (receipt_id, outcome)
);
CREATE FUNCTION protected_audit.record_initial_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_RELID <> 'firm_access.initial_handoffs'::regclass THEN RAISE EXCEPTION 'invalid source'; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO protected_audit.initial_delivery
      (receipt_id, reference, evidence_id, verified_at, lifetime_minutes, outcome)
    SELECT e.receipt_id, NEW.reference, c.evidence_id, c.verified_at, f.lifetime_minutes, NEW.delivery
      FROM protected_audit.events e
      JOIN firm_access.events f ON f.id = e.receipt_id
      JOIN firm_access.invitations i ON i.id = e.invitation_id AND i.organization_id = e.organization_id
      JOIN firm_access.initial_checks c ON c.approval_id = i.approval_id AND c.actor_id = e.actor_id
      WHERE i.id = NEW.invitation_id AND e.outcome IN ('created','replaced');
  ELSE
    -- The original verification can be refreshed before a late reply.
    INSERT INTO protected_audit.initial_delivery
      (receipt_id, reference, evidence_id, verified_at, lifetime_minutes, outcome)
    SELECT d.receipt_id, d.reference, d.evidence_id, d.verified_at, d.lifetime_minutes, NEW.delivery
      FROM protected_audit.initial_delivery d
      JOIN protected_audit.events e USING (receipt_id)
      WHERE d.reference = NEW.reference AND d.outcome = 'unknown' AND e.invitation_id = NEW.invitation_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing provisioning receipt'; END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_initial_delivery() FROM PUBLIC;
CREATE TRIGGER audit_initial_delivery AFTER INSERT OR UPDATE ON firm_access.initial_handoffs
  FOR EACH ROW EXECUTE FUNCTION protected_audit.record_initial_delivery();

SET LOCAL ROLE principle_access_owner;
GRANT SELECT (id, lifetime_minutes) ON firm_access.events TO principle_audit_owner;
CREATE FUNCTION firm_access.issue_initial(approval uuid)
RETURNS TABLE (status text, reference uuid, expires_at timestamptz, attempt uuid,
  address text, firm uuid, invitation uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  caller oid := (SELECT oid FROM pg_roles WHERE rolname = session_user);
  actor firm_access.operators%ROWTYPE;
  checked firm_access.initial_checks%ROWTYPE;
  result record;
  offer firm_access.invitations%ROWTYPE;
  handoff firm_access.initial_handoffs%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM firm_access.operators
    WHERE login_oid = caller AND login_name = session_user FOR SHARE;
  SELECT * INTO checked FROM firm_access.initial_checks
    WHERE approval_id = approval AND actor_id = actor.actor_id FOR SHARE;
  IF NOT FOUND OR current_setting('transaction_isolation') <> 'read committed'
    OR clock_timestamp() < greatest(checked.verified_at, checked.mfa_at) OR clock_timestamp() >= checked.valid_until THEN
    INSERT INTO firm_access.events(login_oid, actor_id, operator_email, outcome)
      VALUES (caller, actor.actor_id, actor.verified_email, 'denied');
    RETURN;
  END IF;
  BEGIN
    SELECT * INTO STRICT result FROM firm_access.provision(approval);
    IF result.invitation_id IS NULL THEN RETURN; END IF;
    SELECT * INTO STRICT offer FROM firm_access.invitations WHERE id = result.invitation_id;
    IF clock_timestamp() >= least(checked.valid_until, offer.expires_at) THEN
      RAISE EXCEPTION 'expired verification or invitation';
    END IF;
    IF result.outcome IN ('created','replaced') THEN
      INSERT INTO firm_access.initial_handoffs(invitation_id) VALUES (offer.id) RETURNING * INTO STRICT handoff;
      attempt := handoff.attempt;
      address := offer.work_email;
      invitation := offer.id;
    ELSE
      SELECT * INTO STRICT handoff FROM firm_access.initial_handoffs WHERE invitation_id = offer.id;
    END IF;
    firm := offer.organization_id;
    status := handoff.delivery;
    reference := handoff.reference;
    expires_at := offer.expires_at;
    RETURN NEXT;
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO firm_access.events(login_oid, actor_id, operator_email, approval_id, outcome)
      VALUES (caller, actor.actor_id, actor.verified_email, approval, 'failed');
  END;
END
$$;
REVOKE ALL ON FUNCTION firm_access.issue_initial(uuid) FROM PUBLIC;

-- Grant only to the trusted delivery adapter. A late confirmation belongs
-- solely to the original attempt and cannot modify the invitation.
CREATE FUNCTION firm_access.observe_initial(key uuid, verdict text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF verdict IS NULL OR verdict NOT IN ('accepted','failed') THEN RETURN false; END IF;
  UPDATE firm_access.initial_handoffs SET delivery = verdict WHERE attempt = key AND delivery = 'unknown';
  RETURN EXISTS (SELECT FROM firm_access.initial_handoffs WHERE attempt = key AND delivery = verdict);
END
$$;
REVOKE ALL ON FUNCTION firm_access.observe_initial(uuid,text) FROM PUBLIC;
RESET ROLE;
