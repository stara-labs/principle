-- Keep the existing protected receipt, retention and hold boundary. Preserve
-- both original event shapes and add only initial administrator entry.
SET LOCAL ROLE principle_audit_owner;
ALTER TABLE protected_audit.events DROP CONSTRAINT events_check,
  ADD CONSTRAINT events_check CHECK (
    (source = 'firm_access.provision' AND actor_role = 'provisioning_operator'
      AND action = 'organization.provision_and_invite' AND outcome IN ('created', 'replaced', 'replayed'))
    OR (source = 'firm_access.activate' AND actor_role = 'administrator'
      AND action = 'invitation.accept_activate_and_start_session' AND outcome = 'activated')
    OR (source = 'firm_access.organization_entry' AND actor_role = 'administrator'
      AND action = 'organization.enter' AND outcome = 'entered'));
CREATE FUNCTION protected_audit.record_entry(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id, organization_id, invitation_id, actor_id, verified_email, actor_role, source, action, outcome)
  SELECT gen_random_uuid(), m.organization_id, m.invitation_id, m.id, p.verified_email, m.role,
    'firm_access.organization_entry', 'organization.enter', 'entered'
    FROM firm_access.memberships m JOIN firm_access.identities p
      ON p.id=m.identity_id AND p.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role='administrator';
  IF NOT FOUND THEN RAISE EXCEPTION 'entry unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_entry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_entry(uuid) TO principle_access_owner;

SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.organization_entry(digest bytea)
RETURNS TABLE (firm uuid, member uuid, label text, actor_role text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  home uuid;
BEGIN
  SELECT organization_id INTO home FROM firm_access.sessions WHERE token_hash=digest;
  SELECT a.organization_id, a.membership_id, c.organization_name, m.role
    INTO firm, member, label, actor_role
    FROM firm_access.checked_session(digest,'read-staff-directory',home,false) a
    JOIN firm_access.memberships m ON m.organization_id=a.organization_id AND m.id=a.membership_id
    JOIN firm_access.invitations i ON i.organization_id=m.organization_id AND i.id=m.invitation_id
    JOIN firm_access.initial_checks c ON c.approval_id=i.approval_id
    WHERE m.role='administrator' AND i.consumed_at IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM protected_audit.record_entry(member);
  RETURN NEXT;
END
$$;
-- A logout can only retire the presented handle, even during an audit outage.
CREATE FUNCTION firm_access.end_session(digest bytea, expected uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF digest IS NULL THEN RETURN false; END IF;
  -- A failed initial read has no membership to echo. Explicit logout
  -- still retires only this browser's current credential.
  UPDATE firm_access.sessions SET revoked_at=clock_timestamp()
    WHERE token_hash=digest AND (expected IS NULL OR membership_id=expected) AND revoked_at IS NULL;
  RETURN NOT EXISTS (SELECT FROM firm_access.sessions WHERE token_hash=digest AND revoked_at IS NULL);
END
$$;
REVOKE ALL ON FUNCTION firm_access.organization_entry(bytea), firm_access.end_session(bytea,uuid) FROM PUBLIC;
RESET ROLE;
