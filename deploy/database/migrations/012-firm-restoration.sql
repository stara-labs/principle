-- Authentication barrier only. No case authority, standing change or runtime grant.
SET LOCAL ROLE principle_access_owner;

-- NULL means no recorded restoration. Require separate reconciliation of
-- pre-012 history before adopting this profile for a previously held firm.
ALTER TABLE firm_access.organizations
  ADD COLUMN authentication_after timestamptz,
  ADD COLUMN restoring_transaction xid8,
  ADD CONSTRAINT restoration_barrier CHECK (
    (restoring_transaction IS NULL AND (authentication_after IS NULL OR isfinite(authentication_after)))
    OR (restoring_transaction IS NOT NULL AND authentication_after IS NOT DISTINCT FROM 'infinity'::timestamptz)
  );

-- A proof can be issued after UPDATE while the restoring transaction is
-- still uncommitted. Until a second transaction observes the committed
-- transition, no finite provider authentication time is sufficient.
CREATE FUNCTION firm_access.await_restoration_commit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  NEW.authentication_after := 'infinity';
  NEW.restoring_transaction := pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.await_restoration_commit() FROM PUBLIC;
CREATE TRIGGER await_restoration_commit BEFORE UPDATE OF active ON firm_access.organizations
  FOR EACH ROW WHEN (NOT OLD.active AND NEW.active)
  EXECUTE FUNCTION firm_access.await_restoration_commit();

-- Owner-only, no standing write. A future approved recovery transaction
-- must retain the xid of its own transition. A stale completion cannot
-- release a later barrier or change the cutoff on a retry.
CREATE FUNCTION firm_access.seal_restoration(firm uuid, restoration xid8) RETURNS boolean
LANGUAGE plpgsql STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
     OR restoration = pg_current_xact_id() THEN RETURN false; END IF;
  UPDATE firm_access.organizations SET authentication_after=clock_timestamp(), restoring_transaction=NULL
    WHERE id=firm AND active AND restoring_transaction=restoration;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION firm_access.seal_restoration(uuid,xid8) FROM PUBLIC;

-- Preserve the lock order, exact binding and receipt from 003. The new
-- signature takes verified auth_time, never token issue or refresh time.
CREATE FUNCTION firm_access.activate(firm uuid, invite uuid, approval uuid, issuer text, tenant text,
  subject text, email text, authenticated bigint, expires bigint, digest bytea)
RETURNS uuid LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  approved firm_access.approvals%ROWTYPE;
  accepted_at timestamptz;
  person firm_access.identities%ROWTYPE;
  member uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN NULL; END IF;
  -- Match provisioning's lock order. Never use the verifier's read as a reservation.
  SELECT * INTO approved FROM firm_access.approvals a
    WHERE a.id = approval AND NOT a.retired AND a.work_email = email FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM FROM firm_access.organizations o
    WHERE o.id = firm AND o.partner_id = approved.partner_id AND o.active
      AND (o.authentication_after IS NULL OR (authenticated>0 AND extract(epoch FROM o.authentication_after)<authenticated))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM FROM firm_access.invitations i
    WHERE i.id = invite AND i.organization_id = firm AND i.approval_id = approval
      AND i.work_email = email AND i.administrator_name = approved.administrator_name
      AND i.cancelled_at IS NULL AND i.consumed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM FROM firm_access.identity_tenants t WHERE t.organization_id = firm
    AND 'https://securetoken.google.com/' || t.project = issuer AND t.tenant = activate.tenant FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Reuse only an exact scoped binding. An email collision cannot link subjects.
  SELECT * INTO person FROM firm_access.identities p
    WHERE p.issuer = activate.issuer AND p.tenant = activate.tenant AND p.subject = activate.subject
    FOR UPDATE;
  IF FOUND AND (person.organization_id <> firm OR person.verified_email <> email) THEN RETURN NULL; END IF;

  accepted_at := clock_timestamp();
  UPDATE firm_access.invitations SET consumed_at = accepted_at
    WHERE id = invite AND issued_at <= accepted_at AND expires_at > accepted_at
      AND authenticated<=extract(epoch FROM accepted_at) AND extract(epoch FROM accepted_at) < expires;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF person.id IS NULL THEN
    INSERT INTO firm_access.identities (organization_id, issuer, tenant, subject, verified_email)
      VALUES (firm, issuer, tenant, subject, email) RETURNING * INTO STRICT person;
  END IF;
  INSERT INTO firm_access.memberships (organization_id, invitation_id, identity_id)
    VALUES (firm, invite, person.id) RETURNING id INTO STRICT member;
  INSERT INTO firm_access.sessions (token_hash, organization_id, membership_id, started_at, idle_until, hard_until)
    VALUES (digest, firm, member, accepted_at, accepted_at + interval '1 hour', accepted_at + interval '8 hours');
  PERFORM protected_audit.record_activation(member);
  RETURN member;
EXCEPTION WHEN OTHERS THEN
  -- Roll the entire block back. Never expose database diagnostics or claims.
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea) FROM PUBLIC;

-- Older verifier images do not supply auth_time. Preserve their ACL and
-- prior behavior only for firms with no recorded restoration. Zero is
-- earlier than any database-recorded restoration.
CREATE OR REPLACE FUNCTION firm_access.activate(firm uuid, invite uuid, approval uuid, issuer text, tenant text,
  subject text, email text, expires bigint, digest bytea)
RETURNS uuid LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT firm_access.activate(firm,invite,approval,issuer,tenant,subject,email,0::bigint,expires,digest)
$$;

-- Keep the 009 transitions and grants. The same standing lock protects
-- the cutoff and session creation, even for invitations issued before a hold.
CREATE OR REPLACE FUNCTION firm_access.accept_staff(firm uuid,invite uuid,issuer text,tenant text,subject text,email text,
    authenticated bigint,expires bigint,digest bytea,display_name text,included text[])
RETURNS uuid LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  person firm_access.identities%ROWTYPE;
  member uuid;
  accepted timestamptz;
BEGIN
  BEGIN
    IF current_setting('transaction_isolation') <> 'read committed'
      OR length(display_name) NOT BETWEEN 1 AND 128 OR display_name<>btrim(display_name)
      OR display_name ~ '[[:cntrl:]]' OR authenticated<=0 OR octet_length(digest)<>32 THEN
      RAISE EXCEPTION 'invalid proof' USING ERRCODE='P0041';
    END IF;
    PERFORM FROM firm_access.organizations WHERE id=firm AND active
      AND (authentication_after IS NULL OR extract(epoch FROM authentication_after)<authenticated)
      FOR NO KEY UPDATE;
    IF NOT FOUND OR NOT firm_access.member_included(firm,included) THEN
      RAISE EXCEPTION 'unavailable' USING ERRCODE='P0041';
    END IF;
    PERFORM FROM firm_access.identity_tenants t WHERE t.organization_id=firm AND t.tenant=accept_staff.tenant
      AND 'https://securetoken.google.com/' || t.project=issuer FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'unbound' USING ERRCODE='P0041'; END IF;
    PERFORM FROM firm_access.memberships m JOIN firm_access.staff_invitations i
      ON i.organization_id=m.organization_id AND i.issuer_id=m.id
      WHERE i.organization_id=firm AND i.id=invite AND i.work_email=email AND i.retired_at IS NULL AND m.active
      FOR SHARE OF m FOR UPDATE OF i;
    IF NOT FOUND THEN RAISE EXCEPTION 'unavailable' USING ERRCODE='P0041'; END IF;

    SELECT * INTO person FROM firm_access.identities p
      WHERE p.issuer=accept_staff.issuer AND p.tenant=accept_staff.tenant AND p.subject=accept_staff.subject
      FOR UPDATE;
    IF FOUND AND (person.organization_id<>firm OR person.verified_email<>email
      OR EXISTS (SELECT FROM firm_access.memberships WHERE identity_id=person.id)) THEN
      RAISE EXCEPTION 'existing binding' USING ERRCODE='P0041';
    END IF;
    -- A collision on verified email never links a different subject.
    -- Recheck the dispatch, current ownership and label after lock waits.
    PERFORM FROM firm_access.staff_context(firm,invite,subject,included) c WHERE c.work_email=email;
    IF NOT FOUND THEN RAISE EXCEPTION 'handoff unavailable' USING ERRCODE='P0041'; END IF;
    IF person.id IS NULL THEN
      INSERT INTO firm_access.identities (organization_id,issuer,tenant,subject,verified_email)
        VALUES (firm,issuer,tenant,subject,email) RETURNING * INTO STRICT person;
    END IF;

    accepted := clock_timestamp();
    UPDATE firm_access.staff_invitations SET accepted_at=accepted,retired_at=accepted
      WHERE id=invite AND organization_id=firm AND retired_at IS NULL
        AND issued_at<=accepted AND accepted<expires_at
        AND authenticated<=extract(epoch FROM accepted) AND extract(epoch FROM accepted)<expires;
    IF NOT FOUND THEN RAISE EXCEPTION 'expired' USING ERRCODE='P0041'; END IF;

    INSERT INTO firm_access.memberships (organization_id,staff_invitation_id,identity_id,role,display_name)
      VALUES (firm,invite,person.id,'member',display_name) RETURNING id INTO STRICT member;
    INSERT INTO firm_access.sessions (token_hash,organization_id,membership_id,started_at,idle_until,hard_until)
      VALUES (digest,firm,member,accepted,accepted+interval '1 hour',accepted+interval '8 hours');
    PERFORM protected_audit.record_staff_acceptance(member);
    RETURN member;
  EXCEPTION WHEN OTHERS THEN
    -- Roll back all state, then retain only the bounded denial. There is no
    -- confirmed actor for this operation. Never log a caller's claims or link.
    PERFORM protected_audit.record_staff_issue(NULL,NULL,NULL,'accept','denied',
      CASE WHEN SQLSTATE='P0041' THEN 'authority' ELSE 'unconfirmed' END);
    RETURN NULL;
  END;
END
$$;
REVOKE ALL ON FUNCTION firm_access.accept_staff(uuid,uuid,text,text,text,text,bigint,bigint,bytea,text,text[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION firm_access.rotate_session(issuer text, tenant text, subject text, email text,
    authenticated bigint, expires bigint, digest bytea,included text[])
RETURNS uuid LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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

RESET ROLE;
