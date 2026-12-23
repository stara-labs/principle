BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_audit_owner;

CREATE FUNCTION protected_audit.record_provisioning()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF TG_RELID <> 'firm_access.events'::regclass OR TG_OP <> 'INSERT' OR TG_WHEN <> 'AFTER' THEN
    RAISE EXCEPTION 'invalid audit source';
  END IF;

  INSERT INTO protected_audit.events
    (receipt_id, organization_id, invitation_id, cancelled_invitation_id, actor_id, verified_email, outcome)
  SELECT NEW.id, org.id, inv.id, previous.id, actor.actor_id, actor.verified_email, NEW.outcome
  FROM firm_access.operators actor
  JOIN pg_catalog.pg_roles login ON login.oid = actor.login_oid AND login.rolname = actor.login_name
  JOIN firm_access.organizations org ON org.id = NEW.organization_id
  JOIN firm_access.invitations inv ON inv.organization_id = org.id AND inv.id = NEW.invitation_id
  JOIN firm_access.approvals approval ON approval.id = inv.approval_id AND approval.partner_id = org.partner_id
  LEFT JOIN firm_access.invitations previous ON previous.id = NEW.cancelled_invitation_id
    AND previous.organization_id = org.id AND previous.id = approval.replaces
    AND previous.cancelled_at IS NOT NULL
  WHERE previous.id IS NOT DISTINCT FROM NEW.cancelled_invitation_id
    AND login.rolname = session_user AND actor.login_oid = NEW.login_oid
    AND actor.actor_id = NEW.actor_id AND actor.verified_email = NEW.operator_email
    AND approval.id = NEW.approval_id AND NOT approval.retired AND inv.cancelled_at IS NULL
    AND NEW.action = 'organization.provision_and_invite'
    AND NEW.reason = 'initial_administrator_onboarding';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid audit attribution';
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Abort the command without exposing failed rows or database diagnostics.
  RAISE EXCEPTION 'protected audit write failed';
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_provisioning() FROM PUBLIC;

CREATE FUNCTION protected_audit.record_activation(member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id, organization_id, invitation_id, actor_id, verified_email, actor_role, source, action, outcome)
  SELECT gen_random_uuid(), m.organization_id, i.id, m.id, p.verified_email, m.role,
    'firm_access.activate', 'invitation.accept_activate_and_start_session', 'activated'
  FROM firm_access.memberships m
  JOIN firm_access.identities p ON p.id = m.identity_id AND p.organization_id = m.organization_id
  JOIN firm_access.invitations i ON i.id = m.invitation_id AND i.organization_id = m.organization_id
  JOIN firm_access.sessions s ON s.membership_id = m.id AND s.organization_id = m.organization_id
  WHERE m.id = member AND m.active AND i.consumed_at = s.started_at AND i.work_email = p.verified_email;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid activation'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_activation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_activation(uuid) TO principle_access_owner;

CREATE FUNCTION protected_audit.record_initial_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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

CREATE FUNCTION protected_audit.record_entry(member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT gen_random_uuid(),m.organization_id,coalesce(m.invitation_id,m.staff_invitation_id),m.id,p.verified_email,m.role,
    'firm_access.organization_entry','organization.enter',
    CASE WHEN m.invitation_id IS NULL THEN 'staff_onboarding' ELSE 'initial_administrator_onboarding' END,'entered'
    FROM firm_access.memberships m JOIN firm_access.identities p
      ON p.id=m.identity_id AND p.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role IN ('administrator','member');
  IF NOT FOUND THEN RAISE EXCEPTION 'entry unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_entry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_entry(uuid) TO principle_access_owner;

CREATE FUNCTION protected_audit.record_return(member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT gen_random_uuid(),m.organization_id,coalesce(m.invitation_id,m.staff_invitation_id),m.id,i.verified_email,m.role,
    'firm_access.sign_in','session.start','verified_return','signed_in'
    FROM firm_access.memberships m JOIN firm_access.identities i
      ON i.id=m.identity_id AND i.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role IN ('administrator','member');
  IF NOT FOUND THEN RAISE EXCEPTION 'sign-in unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_return(uuid) TO principle_access_owner;

COMMIT;
