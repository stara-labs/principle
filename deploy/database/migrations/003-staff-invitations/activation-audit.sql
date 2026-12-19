-- Pending after activation.sql and audit.sql. Install as the separate audit owner.
BEGIN;
CREATE FUNCTION protected_audit.record_activation(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
COMMIT;
