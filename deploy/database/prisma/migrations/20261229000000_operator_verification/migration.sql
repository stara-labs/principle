BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_audit_owner;

-- The operator need not have a firm yet. Preserve the actual calling login
-- and stable references, never the submitted address or the session digest.
CREATE TABLE protected_audit.verification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  login_oid oid NOT NULL,
  actor_id uuid,
  action text NOT NULL CHECK (action IN ('assign', 'retire', 'confirm')),
  approval_id uuid,
  request_id uuid,
  evidence_id uuid,
  succeeded boolean NOT NULL,
  CHECK (NOT succeeded OR (actor_id IS NOT NULL AND approval_id IS NOT NULL AND request_id IS NOT NULL)),
  CHECK ((evidence_id IS NOT NULL) = (action = 'confirm' AND succeeded))
);

CREATE FUNCTION protected_audit.record_verification(
  operation text, actor uuid, approval uuid, request_id uuid, evidence uuid, changed boolean
)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO protected_audit.verification_events
    (login_oid, actor_id, action, approval_id, request_id, evidence_id, succeeded)
  VALUES (session_user::regrole, actor, operation, approval, request_id, evidence, changed)
$$;
REVOKE ALL ON FUNCTION protected_audit.record_verification(text,uuid,uuid,uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_verification(text,uuid,uuid,uuid,uuid,boolean) TO principle_access_owner;
RESET ROLE;

SET LOCAL ROLE principle_access_owner;

CREATE TABLE firm_access.verification_requests (
  approval_id uuid PRIMARY KEY REFERENCES firm_access.approvals(id),
  request_id uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL,
  login_oid oid NOT NULL,
  organization_name text NOT NULL CHECK (length(btrim(organization_name)) BETWEEN 1 AND 120),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  CHECK (request_id <> approval_id)
);
CREATE INDEX verification_requests_actor_id_expires_at_idx
  ON firm_access.verification_requests(actor_id, expires_at);

-- New firms have no invitation. Existing firms can only replace the exact
-- unconsumed offer from a retired synthetic approval for the same firm.
CREATE FUNCTION firm_access.eligible_invitation(partner uuid, prior uuid, organization text)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  firm firm_access.organizations%ROWTYPE;
BEGIN
  SELECT * INTO firm FROM firm_access.organizations WHERE partner_id = partner FOR SHARE;
  IF NOT FOUND THEN RETURN prior IS NULL; END IF;
  IF NOT firm.active OR prior IS NULL
    OR EXISTS (SELECT FROM firm_access.memberships WHERE organization_id = firm.id) THEN
    RETURN false;
  END IF;

  PERFORM FROM firm_access.invitations i
    JOIN firm_access.approvals a ON a.id = i.approval_id
    JOIN firm_access.verification_requests r ON r.approval_id = a.id
    WHERE i.id = prior AND i.organization_id = firm.id AND a.partner_id = partner AND a.retired
      AND i.work_email = a.work_email AND i.administrator_name = a.administrator_name
      AND r.organization_name = organization COLLATE "C"
      AND i.consumed_at IS NULL AND i.cancelled_at IS NULL
    FOR SHARE OF i;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION firm_access.eligible_invitation(uuid,uuid,text) FROM PUBLIC;

-- Only the protected approval process acting as the schema owner may add
-- or retire an assignment. Neither operation provisions a firm or a session.
CREATE FUNCTION firm_access.assign_synthetic(
  approval uuid, partner uuid, request_id uuid, actor uuid, organization text,
  recipient text, email text, expires_at timestamptz, replaces uuid DEFAULT NULL
)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  principal oid;
  assigned boolean := false;
BEGIN
  IF current_user <> 'principle_access_owner' OR current_setting('transaction_isolation') <> 'read committed'
    OR session_user IN ('principle_staging_operator_primary', 'principle_staging_operator_backup') THEN
    RETURN false;
  END IF;

  SELECT o.login_oid INTO principal FROM firm_access.operators o
    JOIN pg_roles r ON r.oid = o.login_oid AND r.rolname = o.login_name
    WHERE o.actor_id = actor AND o.login_name IN ('principle_staging_operator_primary','principle_staging_operator_backup')
    FOR SHARE OF o;

  IF FOUND AND request_id <> approval AND partner IS NOT NULL
    AND length(email) <= 254 AND email COLLATE "C" ~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@example[.]test$'
    AND length(btrim(organization)) BETWEEN 1 AND 120 AND length(btrim(recipient)) BETWEEN 1 AND 120
    AND isfinite(expires_at) AND expires_at > clock_timestamp()
    AND firm_access.eligible_invitation(partner, replaces, organization) THEN
    BEGIN
      INSERT INTO firm_access.approvals(id, partner_id, administrator_name, work_email, replaces)
        VALUES (approval, partner, recipient, email, replaces);
      INSERT INTO firm_access.verification_requests
        (approval_id, request_id, actor_id, login_oid, organization_name, expires_at)
        VALUES (approval, request_id, actor, principal, organization, expires_at);
      assigned := true;
    EXCEPTION WHEN unique_violation THEN
      -- A duplicate can never create a second approval or move the deadline.
      assigned := false;
    END;
  END IF;

  PERFORM protected_audit.record_verification('assign', actor, approval, request_id, NULL, assigned);
  IF assigned AND clock_timestamp() >= expires_at THEN RAISE EXCEPTION 'Approval window ended'; END IF;
  RETURN assigned;
END $$;
REVOKE ALL ON FUNCTION firm_access.assign_synthetic(uuid,uuid,uuid,uuid,text,text,text,timestamptz,uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.retire_synthetic(approval uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  assignment firm_access.verification_requests%ROWTYPE;
  partner uuid;
  changed boolean := false;
BEGIN
  IF current_user <> 'principle_access_owner' OR current_setting('transaction_isolation') <> 'read committed'
    OR session_user IN ('principle_staging_operator_primary', 'principle_staging_operator_backup') THEN
    RETURN false;
  END IF;

  -- Activation and provisioning both lock the current approval first.
  SELECT partner_id INTO partner FROM firm_access.approvals
    WHERE id = approval AND NOT retired FOR UPDATE;
  SELECT * INTO assignment FROM firm_access.verification_requests WHERE approval_id = approval;
  IF FOUND AND partner IS NOT NULL AND NOT EXISTS (
    SELECT FROM firm_access.organizations f JOIN firm_access.invitations i ON i.organization_id = f.id
    WHERE f.partner_id = partner AND i.consumed_at IS NOT NULL
  ) THEN
    UPDATE firm_access.approvals SET retired = true WHERE id = approval;
    changed := FOUND;
  END IF;
  PERFORM protected_audit.record_verification('retire', assignment.actor_id, approval, assignment.request_id, NULL, changed);
  RETURN changed;
END $$;
REVOKE ALL ON FUNCTION firm_access.retire_synthetic(uuid) FROM PUBLIC;

-- Use the same actor-then-session lock order as session issuance and
-- revocation. Reject elevated or substituted logins even on a valid digest.
CREATE FUNCTION firm_access.verification_session(key bytea)
RETURNS firm_access.operator_sessions LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid;
  login firm_access.operator_sessions%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR session_user NOT IN ('principle_staging_operator_primary', 'principle_staging_operator_backup')
    OR octet_length(key) IS DISTINCT FROM 32 THEN RETURN NULL; END IF;
  SELECT actor_id INTO actor FROM firm_access.operators
    WHERE login_name = session_user AND login_oid = session_user::regrole FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO login FROM firm_access.operator_sessions
    WHERE actor_id = actor AND digest = key AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND OR clock_timestamp() < login.mfa_at OR clock_timestamp() >= login.expires_at
    OR login.expires_at > login.mfa_at + interval '5 minutes'
    OR NOT firm_access.restricted_operator_login(session_user::regrole)
    OR NOT has_function_privilege(session_user, 'firm_access.operator_binding(uuid,text)', 'EXECUTE')
    OR NOT has_function_privilege(session_user, 'firm_access.operator_queue(bytea)', 'EXECUTE')
    OR NOT has_function_privilege(session_user, 'firm_access.panel_issue(bytea,uuid,uuid,text,text)', 'EXECUTE')
    OR NOT has_function_privilege(session_user, 'firm_access.pending_verifications(bytea)', 'EXECUTE')
    OR NOT has_function_privilege(session_user, 'firm_access.confirm_recipient(bytea,uuid,uuid,text)', 'EXECUTE')
    OR has_function_privilege(session_user, 'firm_access.provision(uuid)', 'EXECUTE')
    OR has_function_privilege(session_user, 'firm_access.observe_initial(uuid,text)', 'EXECUTE') THEN
    RETURN NULL;
  END IF;
  RETURN login;
END $$;
REVOKE ALL ON FUNCTION firm_access.verification_session(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.pending_verifications(key bytea)
RETURNS TABLE(approval uuid, request_id uuid, organization text, recipient text, email text,
              replacement boolean, firm uuid, until_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
BEGIN
  login := firm_access.verification_session(key);
  IF login.actor_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    SELECT a.id, r.request_id, r.organization_name, a.administrator_name, a.work_email,
      a.replaces IS NOT NULL, f.id, least(r.expires_at, login.expires_at)
    FROM firm_access.verification_requests r
    JOIN firm_access.approvals a ON a.id = r.approval_id
    LEFT JOIN firm_access.organizations f ON f.partner_id = a.partner_id
    WHERE r.actor_id = login.actor_id AND r.login_oid = session_user::regrole
      AND NOT a.retired AND a.work_email LIKE '%@example.test'
      AND NOT EXISTS (SELECT FROM firm_access.initial_checks c WHERE c.approval_id = a.id)
      AND clock_timestamp() < least(r.expires_at, login.expires_at)
      AND firm_access.eligible_invitation(a.partner_id, a.replaces, r.organization_name)
    ORDER BY r.organization_name, a.id;
END $$;
REVOKE ALL ON FUNCTION firm_access.pending_verifications(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.confirm_recipient(key bytea, approval uuid, request_id uuid, email text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
  selected record;
  evidence uuid;
  deadline timestamptz;
  sampled timestamptz;
  authorized boolean;
BEGIN
  login := firm_access.verification_session(key);
  IF login.actor_id IS NULL THEN
    PERFORM protected_audit.record_verification('confirm', NULL, NULL, NULL, NULL, false);
    RETURN false;
  END IF;

  -- Serialize against another confirmation and approval retirement. Do not
  -- persist arbitrary client identifiers when the assignment does not match.
  SELECT a.id, a.partner_id, a.replaces, r.organization_name, r.expires_at, r.request_id
    INTO selected FROM firm_access.verification_requests r
    JOIN firm_access.approvals a ON a.id = r.approval_id
    WHERE a.id = approval AND r.request_id = confirm_recipient.request_id
      AND r.actor_id = login.actor_id AND r.login_oid = session_user::regrole
      AND NOT a.retired AND a.work_email = email COLLATE "C" AND a.work_email LIKE '%@example.test'
    FOR UPDATE OF a;
  IF FOUND AND firm_access.eligible_invitation(selected.partner_id, selected.replaces, selected.organization_name) THEN
    -- Row locks protect the actor and session, but cannot freeze role
    -- membership or grants. Recheck after any wait for the current offer.
    authorized := (firm_access.verification_session(key)).actor_id = login.actor_id;
    deadline := least(login.expires_at, selected.expires_at);
    sampled := clock_timestamp();
    IF authorized AND sampled >= login.mfa_at AND sampled < deadline THEN
      INSERT INTO firm_access.initial_checks
        (approval_id, actor_id, evidence_id, mfa_at, verification, organization_name, verified_at, valid_until)
        VALUES (selected.id, login.actor_id, gen_random_uuid(), login.mfa_at, 'existing_contact_confirmed',
                selected.organization_name, sampled, deadline)
        ON CONFLICT (approval_id) DO NOTHING RETURNING evidence_id INTO evidence;
    END IF;
  END IF;

  PERFORM protected_audit.record_verification(
    'confirm', login.actor_id, selected.id, selected.request_id, evidence, evidence IS NOT NULL);
  -- A receipt write can itself wait. Fail the transaction if authority
  -- ended while either the proof or its protected evidence was persisted.
  IF evidence IS NOT NULL AND (clock_timestamp() >= deadline
    OR (firm_access.verification_session(key)).actor_id IS DISTINCT FROM login.actor_id) THEN
    RAISE EXCEPTION 'Verification window ended';
  END IF;
  RETURN evidence IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION firm_access.confirm_recipient(bytea,uuid,uuid,text) FROM PUBLIC;
RESET ROLE;
COMMIT;
