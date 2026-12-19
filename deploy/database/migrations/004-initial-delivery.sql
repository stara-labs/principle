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

-- Only a trusted internal identity host may bind individual MFA sessions.
-- No session writer, login or runtime grant is installed here.
SET LOCAL ROLE principle_access_owner;
CREATE TABLE firm_access.operator_sessions (
  digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
  actor_id uuid NOT NULL REFERENCES firm_access.operators(actor_id) ON DELETE CASCADE,
  mfa_at timestamptz NOT NULL CHECK (isfinite(mfa_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > mfa_at),
  revoked_at timestamptz
);

CREATE FUNCTION firm_access.operator_queue(key bytea)
RETURNS TABLE (approval uuid, organization text, recipient text, email text, replacement boolean,
  firm uuid, expiry timestamptz, delivery text, reference uuid, until_at timestamptz, evidence uuid)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
BEGIN
  SELECT s.* INTO login FROM firm_access.operator_sessions s
    JOIN firm_access.operators o ON o.actor_id=s.actor_id
    WHERE s.digest=key AND s.revoked_at IS NULL AND o.login_name=session_user
      AND o.login_oid=(SELECT oid FROM pg_roles WHERE rolname=session_user)
    FOR SHARE OF s,o;
  IF NOT FOUND OR clock_timestamp() < login.mfa_at
    OR clock_timestamp() >= login.expires_at THEN RAISE EXCEPTION 'unavailable'; END IF;
  RETURN QUERY
    SELECT a.id,c.organization_name,a.administrator_name,a.work_email,a.replaces IS NOT NULL,
      f.id,i.expires_at,h.delivery,h.reference,least(login.expires_at,c.valid_until),c.evidence_id
    FROM firm_access.initial_checks c JOIN firm_access.approvals a ON a.id=c.approval_id
    LEFT JOIN firm_access.organizations f ON f.partner_id=a.partner_id
    LEFT JOIN firm_access.invitations i ON i.approval_id=a.id AND i.organization_id=f.id
    LEFT JOIN firm_access.initial_handoffs h ON h.invitation_id=i.id
    WHERE c.actor_id=login.actor_id AND NOT a.retired
      AND clock_timestamp() >= greatest(c.verified_at,c.mfa_at) AND clock_timestamp()<c.valid_until
      AND (f.id IS NULL OR f.active) AND i.cancelled_at IS NULL
      AND NOT EXISTS (SELECT FROM firm_access.invitations used
        WHERE used.organization_id=f.id AND used.consumed_at IS NOT NULL)
    ORDER BY c.organization_name,a.id;
END
$$;

CREATE FUNCTION firm_access.panel_issue(key bytea, approval uuid, proof uuid, confirmed text, purpose text)
RETURNS TABLE (status text, reference uuid, expires_at timestamptz, attempt uuid,
  address text, firm uuid, invitation uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  deadline timestamptz;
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
  SELECT q.until_at INTO deadline FROM firm_access.operator_queue(key) q
    WHERE q.approval=panel_issue.approval AND q.evidence=proof AND q.email=confirmed COLLATE "C"
      AND purpose='initial_administrator_onboarding';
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
    IF clock_timestamp() >= least(deadline, checked.valid_until, offer.expires_at) THEN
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
REVOKE ALL ON FUNCTION firm_access.panel_issue(bytea,uuid,uuid,text,text) FROM PUBLIC;

REVOKE ALL ON FUNCTION firm_access.operator_queue(bytea) FROM PUBLIC;
RESET ROLE;

-- The backend checks both the stable actor ID and verified work address
-- against the individual database principal selected by the signed IAP subject.
SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.operator_binding(actor uuid, email text) RETURNS boolean
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM firm_access.operators o WHERE o.login_name=session_user
    AND o.login_oid=(SELECT oid FROM pg_roles WHERE rolname=session_user)
    AND o.actor_id=actor AND o.verified_email=email COLLATE "C")
$$;
REVOKE ALL ON FUNCTION firm_access.operator_binding(uuid,text) FROM PUBLIC;
RESET ROLE;
