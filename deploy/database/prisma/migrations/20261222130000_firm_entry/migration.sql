BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.organization_entry_with_members(digest bytea, included text[])
 RETURNS TABLE(firm uuid, member uuid, label text, actor_role text)
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  candidate uuid;
BEGIN
  SELECT membership_id INTO candidate FROM firm_access.sessions WHERE token_hash=digest;
  SELECT a.organization_id,a.membership_id INTO firm,member
    FROM firm_access.checked_session(digest,'read-own-profile',candidate,false) a;
  IF NOT FOUND THEN RETURN; END IF;
  -- Keep administrator entry independent of the optional member rollout.
  -- Re-read the role after standing locks. Entry never returns profile data.
  SELECT c.organization_name,m.role INTO label,actor_role
    FROM firm_access.memberships m
    JOIN firm_access.invitations i ON i.organization_id=m.organization_id AND i.consumed_at IS NOT NULL
    JOIN firm_access.initial_checks c ON c.approval_id=i.approval_id
    WHERE m.organization_id=firm AND m.id=member
      AND (m.role='administrator' OR (m.role='member' AND firm_access.member_included(firm,included)));
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM protected_audit.record_entry(member);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION firm_access.organization_entry_with_members(bytea,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.organization_entry(digest bytea)
 RETURNS TABLE(firm uuid, member uuid, label text, actor_role text)
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT firm,member,label,actor_role
    FROM firm_access.organization_entry_with_members(digest,ARRAY[]::text[])
$$;
REVOKE ALL ON FUNCTION firm_access.organization_entry(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.organization_features(digest bytea, included text[])
 RETURNS TABLE(firm uuid, member uuid, label text, actor_role text, invitations boolean, profiles boolean, management boolean)
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT e.firm,e.member,e.label,e.actor_role,
    e.actor_role='administrator' AND firm_access.feature_enabled(e.firm,'staffInvitations'),
    firm_access.member_included(e.firm,included),
    e.actor_role='administrator' AND firm_access.feature_enabled(e.firm,'membershipManagement')
    FROM firm_access.organization_entry_with_members(digest,included) e
$$;
REVOKE ALL ON FUNCTION firm_access.organization_features(bytea,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.rotate_session(
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  digest bytea,
  included text[])
 RETURNS uuid
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  firm uuid;
  person uuid;
  accepted_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN NULL; END IF;
  SELECT o.id INTO firm FROM firm_access.organizations o
    JOIN firm_access.identity_tenants t ON t.organization_id=o.id
    WHERE o.active AND (o.authentication_after IS NULL OR extract(epoch FROM o.authentication_after)<authenticated)
      AND t.tenant=rotate_session.tenant AND 'https://securetoken.google.com/' || t.project=issuer
    FOR SHARE OF o,t;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT m.id INTO person FROM firm_access.memberships m
    JOIN firm_access.identities i ON i.id=m.identity_id AND i.organization_id=m.organization_id
    WHERE m.organization_id=firm AND m.active
      AND (m.role='administrator' OR (m.role='member' AND firm_access.member_included(firm,included)))
      AND (m.reactivated_at IS NULL OR extract(epoch FROM m.reactivated_at)<authenticated)
      AND i.issuer=rotate_session.issuer AND i.tenant=rotate_session.tenant AND i.subject=rotate_session.subject
      AND i.verified_email=rotate_session.email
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
REVOKE ALL ON FUNCTION firm_access.rotate_session(text,text,text,text,bigint,bigint,bytea,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.sign_in(
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  digest bytea)
 RETURNS uuid
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT firm_access.rotate_session(issuer,tenant,subject,email,authenticated,expires,digest,ARRAY[]::text[])
$$;
REVOKE ALL ON FUNCTION firm_access.sign_in(text,text,text,text,bigint,bigint,bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.sign_in_with_members(
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  digest bytea,
  included text[])
 RETURNS uuid
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT firm_access.rotate_session(issuer,tenant,subject,email,authenticated,expires,digest,included)
$$;
REVOKE ALL ON FUNCTION firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[]) FROM PUBLIC;

COMMIT;
