-- Only the explicit migrate-staff profile installs this version.
-- The migration login must already have authority to assume both dedicated owners.
SET LOCAL ROLE principle_access_owner;
-- include firm-access
-- include identity
-- include activation
-- include request-guard
-- include staff-issue

-- Order attempts by insertion under the existing firm lock, never by reply time.
ALTER TABLE firm_access.staff_actions ADD COLUMN ordinal bigint GENERATED ALWAYS AS IDENTITY;
CREATE INDEX staff_attempt_order ON firm_access.staff_actions (invitation_id, ordinal DESC);

GRANT USAGE ON SCHEMA firm_access TO principle_audit_owner;
GRANT TRIGGER, SELECT (outcome) ON firm_access.events TO principle_audit_owner;
GRANT REFERENCES (id), SELECT (id, partner_id) ON firm_access.organizations TO principle_audit_owner;
GRANT SELECT (id, organization_id, approval_id, cancelled_at, consumed_at, work_email)
  ON firm_access.invitations TO principle_audit_owner;
GRANT SELECT (id, partner_id, retired, replaces) ON firm_access.approvals TO principle_audit_owner;
GRANT SELECT (login_oid, login_name, actor_id, verified_email) ON firm_access.operators TO principle_audit_owner;
GRANT SELECT (organization_id, id, identity_id, invitation_id, active, role)
  ON firm_access.memberships TO principle_audit_owner;
GRANT SELECT (organization_id, id, verified_email) ON firm_access.identities TO principle_audit_owner;
GRANT SELECT (organization_id, membership_id, started_at) ON firm_access.sessions TO principle_audit_owner;
GRANT SELECT (id, organization_id, actor_id, operation, target_id, invitation_id)
  ON firm_access.staff_actions TO principle_audit_owner;

SET LOCAL ROLE principle_audit_owner;
-- include audit
-- include activation-audit
-- include staff-issue-audit
-- include retention
GRANT USAGE ON SCHEMA protected_audit TO principle_access_owner;
GRANT EXECUTE ON FUNCTION protected_audit.record_activation(uuid),
  protected_audit.staff_failure(uuid,uuid,text,uuid,text),
  protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) TO principle_access_owner;

SET LOCAL ROLE principle_access_owner;
-- Only the session selects the firm and actor. An empty list still
-- identifies the session's firm. The API never returns the recovery key.
CREATE FUNCTION firm_access.pending_staff(digest bytea,
  claimed text DEFAULT NULL, target text DEFAULT NULL)
RETURNS TABLE (firm uuid, reference uuid, email text, expires_at timestamptz, delivery text, recovery uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  home uuid;
  actor uuid;
  candidate uuid;
  op text := CASE WHEN claimed IS NULL AND target IS NULL THEN 'list' ELSE 'check' END;
BEGIN
  SELECT s.organization_id, s.membership_id INTO home, candidate FROM firm_access.sessions s
    WHERE s.token_hash = digest AND s.revoked_at IS NULL;
  SELECT a.membership_id INTO actor FROM firm_access.staff_invitation_actor(digest, home) a;
  IF actor IS NULL THEN
    SELECT a.organization_id, a.membership_id INTO home, actor
      FROM firm_access.checked_session(digest, 'read-own-profile', candidate, false) a;
  ELSE
    RETURN QUERY
      SELECT home, i.id, i.work_email, i.expires_at, attempt.delivery, attempt.request_id
      FROM (SELECT home AS id) org
      LEFT JOIN firm_access.staff_invitations i ON i.organization_id = org.id
        AND i.retired_at IS NULL AND i.expires_at > clock_timestamp()
      LEFT JOIN LATERAL (
        SELECT d.delivery, d.request_id FROM firm_access.staff_actions d
        WHERE d.organization_id = home AND d.invitation_id = i.id AND d.attempt_id IS NOT NULL
        ORDER BY d.ordinal DESC LIMIT 1
      ) attempt ON true
      WHERE op = 'list' OR (home::text = claimed AND i.id::text = target)
      ORDER BY i.issued_at DESC, i.id;
    IF FOUND THEN RETURN; END IF;
  END IF;
  -- Never retain a caller's claimed scope or reference on a denial.
  BEGIN
    PERFORM protected_audit.record_staff_issue(home, actor, NULL, op, 'denied', 'authority');
  EXCEPTION WHEN OTHERS THEN
    PERFORM protected_audit.staff_failure(home, actor, op, NULL, 'denial');
  END;
END
$$;
REVOKE ALL ON FUNCTION firm_access.pending_staff(bytea,text,text) FROM PUBLIC;
GRANT USAGE ON SCHEMA firm_access TO principle_staff_issuer, principle_staff_observer, principle_staff_sender;
GRANT EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text),
  firm_access.staff_action(bytea,uuid,uuid,text,uuid,text) TO principle_staff_issuer;
GRANT EXECUTE ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid),
  firm_access.reconcile_staff_send(uuid,uuid) TO principle_staff_observer;
GRANT EXECUTE ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text) TO principle_staff_sender;
RESET ROLE;
