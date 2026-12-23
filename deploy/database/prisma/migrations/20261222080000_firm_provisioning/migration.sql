BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.provision(request_id uuid)
 RETURNS TABLE(outcome text, organization_id uuid, invitation_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  caller constant oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
  actor firm_access.operators%ROWTYPE;
  approved firm_access.approvals%ROWTYPE;
  firm firm_access.organizations%ROWTYPE;
  previous firm_access.invitations%ROWTYPE;
  issued timestamptz;
  cancelled uuid;
BEGIN
  outcome := 'denied';
  SELECT * INTO actor FROM firm_access.operators
    WHERE login_oid = caller AND login_name = session_user FOR SHARE;
  IF FOUND THEN
    -- Serialize this partner's requests and retirement of this approval.
    SELECT * INTO approved FROM firm_access.approvals
      WHERE id = request_id AND NOT retired FOR UPDATE;
    IF FOUND THEN
      BEGIN
        SELECT * INTO firm FROM firm_access.organizations
          WHERE partner_id = approved.partner_id FOR UPDATE;
        IF NOT FOUND AND approved.replaces IS NULL THEN
          INSERT INTO firm_access.organizations (partner_id)
            VALUES (approved.partner_id) RETURNING * INTO firm;
        END IF;

        SELECT * INTO previous FROM firm_access.invitations i
          WHERE i.organization_id = firm.id AND i.cancelled_at IS NULL FOR UPDATE;
        issued := clock_timestamp();
        -- Consumption is terminal, including after suspension or a fresh approval.
        IF NOT firm.active OR previous.consumed_at IS NOT NULL THEN
          outcome := 'denied';
        ELSIF previous.approval_id = request_id THEN
          IF previous.expires_at > issued AND previous.work_email = approved.work_email
             AND previous.administrator_name = approved.administrator_name THEN
            outcome := 'replayed';
            invitation_id := previous.id;
          END IF;
        ELSIF firm.id IS NOT NULL AND previous.id IS NOT DISTINCT FROM approved.replaces THEN
          IF previous.id IS NOT NULL THEN
            UPDATE firm_access.invitations SET cancelled_at = issued
              WHERE id = previous.id RETURNING id INTO cancelled;
            outcome := 'replaced';
          ELSE
            outcome := 'created';
          END IF;
          INSERT INTO firm_access.invitations
            (organization_id, approval_id, administrator_name, work_email, issued_at, expires_at)
          VALUES (firm.id, approved.id, approved.administrator_name, approved.work_email,
            issued, issued + make_interval(mins => firm.invitation_minutes))
          RETURNING id INTO invitation_id;
        END IF;
        IF invitation_id IS NOT NULL THEN
          organization_id := firm.id;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        -- Roll back the complete mutation before recording a sanitized failure.
        outcome := 'failed';
        organization_id := NULL;
        invitation_id := NULL;
        cancelled := NULL;
      END;
    END IF;
  END IF;

  -- Receipt failure must abort the mutation too.
  INSERT INTO firm_access.events
    (login_oid, actor_id, operator_email, approval_id, organization_id, invitation_id,
     cancelled_invitation_id, lifetime_minutes, outcome)
  VALUES (caller, actor.actor_id, actor.verified_email, request_id, organization_id,
    invitation_id, cancelled, firm.invitation_minutes, outcome);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION firm_access.provision(uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.initial_context(firm uuid, invitation uuid)
 RETURNS TABLE(organization_id uuid, invitation_id uuid, approval_id uuid, project text, tenant text, work_email text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT o.id, i.id, a.id, t.project, t.tenant, i.work_email
  FROM firm_access.organizations o
  JOIN firm_access.identity_tenants t ON t.organization_id = o.id
  JOIN firm_access.invitations i ON i.organization_id = o.id
  JOIN firm_access.approvals a ON a.id = i.approval_id AND a.partner_id = o.partner_id
  WHERE o.id = firm AND o.active AND i.id = invitation AND i.consumed_at IS NULL AND i.cancelled_at IS NULL
    AND i.issued_at <= statement_timestamp() AND i.expires_at > statement_timestamp()
    AND NOT a.retired AND a.work_email = i.work_email AND a.administrator_name = i.administrator_name
$$;
REVOKE ALL ON FUNCTION firm_access.initial_context(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.initial_label(firm uuid, invite uuid)
 RETURNS text
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT c.organization_name
    FROM firm_access.initial_context(firm, invite) context
    JOIN firm_access.initial_checks c ON c.approval_id = context.approval_id
    JOIN firm_access.initial_handoffs h ON h.invitation_id = context.invitation_id
    WHERE h.delivery <> 'failed'
$$;
REVOKE ALL ON FUNCTION firm_access.initial_label(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.keep_approved_recipient()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF OLD.retired OR NOT NEW.retired OR
    (NEW.id, NEW.partner_id, NEW.administrator_name, NEW.work_email, NEW.replaces)
    IS DISTINCT FROM (OLD.id, OLD.partner_id, OLD.administrator_name, OLD.work_email, OLD.replaces)
  THEN RAISE EXCEPTION 'replace approval instead'; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.keep_approved_recipient() FROM PUBLIC;

CREATE FUNCTION firm_access.guard_initial_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF EXISTS (SELECT FROM firm_access.initial_checks WHERE approval_id = NEW.approval_id) THEN
    PERFORM FROM firm_access.initial_handoffs
      WHERE invitation_id = NEW.id AND delivery <> 'failed' FOR SHARE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'handoff unavailable'; END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.guard_initial_delivery() FROM PUBLIC;

CREATE FUNCTION firm_access.observe_initial(key uuid, verdict text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF verdict IS NULL OR verdict NOT IN ('accepted','failed') THEN RETURN false; END IF;
  UPDATE firm_access.initial_handoffs SET delivery = verdict WHERE attempt = key AND delivery = 'unknown';
  RETURN EXISTS (SELECT FROM firm_access.initial_handoffs WHERE attempt = key AND delivery = verdict);
END
$$;
REVOKE ALL ON FUNCTION firm_access.observe_initial(uuid,text) FROM PUBLIC;

COMMIT;
