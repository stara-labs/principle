BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.await_restoration_commit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  NEW.authentication_after := 'infinity';
  NEW.restoring_transaction := pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.await_restoration_commit() FROM PUBLIC;

CREATE FUNCTION firm_access.seal_restoration(firm uuid, restoration xid8)
 RETURNS boolean
 LANGUAGE plpgsql
 STRICT
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
     OR restoration = pg_current_xact_id() THEN RETURN false; END IF;
  UPDATE firm_access.organizations SET authentication_after=clock_timestamp(), restoring_transaction=NULL
    WHERE id=firm AND active AND restoring_transaction=restoration;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION firm_access.seal_restoration(uuid,xid8) FROM PUBLIC;

CREATE FUNCTION firm_access.activate(
  firm uuid,
  invite uuid,
  approval uuid,
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  digest bytea)
 RETURNS uuid
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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

COMMIT;
