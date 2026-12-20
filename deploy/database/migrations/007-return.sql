-- A new sign-in receipt is distinct from initial activation. No invitation
-- transition, membership creation or role change is allowed here.
SET LOCAL ROLE principle_audit_owner;
ALTER TABLE protected_audit.events DROP CONSTRAINT events_check,
  DROP CONSTRAINT events_reason_check,
  ADD CONSTRAINT events_reason_check CHECK (
    reason = CASE WHEN source = 'firm_access.sign_in' THEN 'verified_return' ELSE 'initial_administrator_onboarding' END),
  ADD CONSTRAINT events_check CHECK (
    (source = 'firm_access.provision' AND actor_role = 'provisioning_operator'
      AND action = 'organization.provision_and_invite' AND outcome IN ('created', 'replaced', 'replayed'))
    OR (source = 'firm_access.activate' AND actor_role = 'administrator'
      AND action = 'invitation.accept_activate_and_start_session' AND outcome = 'activated')
    OR (source = 'firm_access.organization_entry' AND actor_role = 'administrator'
      AND action = 'organization.enter' AND outcome = 'entered')
    OR (source = 'firm_access.sign_in' AND actor_role = 'administrator'
      AND action = 'session.start' AND outcome = 'signed_in'));

CREATE FUNCTION protected_audit.record_return(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id, organization_id, invitation_id, actor_id, verified_email, actor_role, source, action, reason, outcome)
  SELECT gen_random_uuid(), m.organization_id, m.invitation_id, m.id, i.verified_email, m.role,
    'firm_access.sign_in', 'session.start', 'verified_return', 'signed_in'
    FROM firm_access.memberships m JOIN firm_access.identities i
      ON i.id=m.identity_id AND i.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role='administrator';
  IF NOT FOUND THEN RAISE EXCEPTION 'sign-in unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_return(uuid) TO principle_access_owner;

SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.sign_in(issuer text, tenant text, subject text, email text,
    authenticated bigint, expires bigint, digest bytea)
RETURNS uuid LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  firm uuid;
  person uuid;
  accepted_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN NULL; END IF;
  SELECT o.id INTO firm FROM firm_access.organizations o
    JOIN firm_access.identity_tenants t ON t.organization_id=o.id
    WHERE o.active AND t.tenant=sign_in.tenant AND 'https://securetoken.google.com/' || t.project=issuer
    FOR SHARE OF o,t;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT m.id INTO person FROM firm_access.memberships m
    JOIN firm_access.identities i ON i.id=m.identity_id AND i.organization_id=m.organization_id
    WHERE m.organization_id=firm AND m.active AND m.role='administrator'
      AND i.issuer=sign_in.issuer AND i.tenant=sign_in.tenant AND i.subject=sign_in.subject
      AND i.verified_email=sign_in.email
    FOR UPDATE OF m FOR SHARE OF i;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Reject replay and refresh of an earlier authentication. Lock the member
  -- before taking this snapshot so concurrent uses cannot both succeed.
  PERFORM FROM firm_access.sessions WHERE membership_id=person FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT FROM firm_access.sessions WHERE membership_id=person AND
    extract(epoch FROM greatest(started_at,revoked_at)) >= authenticated) THEN RETURN NULL; END IF;
  accepted_at := clock_timestamp();
  IF extract(epoch FROM accepted_at) >= expires OR extract(epoch FROM accepted_at) < authenticated
    OR octet_length(digest) <> 32 THEN RETURN NULL; END IF;
  -- Rotate only this identity's sessions, including an unreachable handle
  -- from a lost acceptance response. A failed receipt rolls back rotation.
  UPDATE firm_access.sessions SET revoked_at=accepted_at
    WHERE membership_id=person AND organization_id=firm AND revoked_at IS NULL;
  INSERT INTO firm_access.sessions (token_hash, organization_id, membership_id, started_at, idle_until, hard_until)
    VALUES (digest, firm, person, accepted_at, accepted_at + interval '1 hour', accepted_at + interval '8 hours');
  PERFORM protected_audit.record_return(person);
  RETURN person;
END
$$;
REVOKE ALL ON FUNCTION firm_access.sign_in(text,text,text,text,bigint,bigint,bytea) FROM PUBLIC;
RESET ROLE;
