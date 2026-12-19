-- Pending after firm-access.sql and identity.sql. No runtime grants.
BEGIN;
CREATE TABLE firm_access.identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES firm_access.organizations,
  issuer text COLLATE "C" NOT NULL,
  tenant text COLLATE "C" NOT NULL,
  subject text COLLATE "C" NOT NULL CHECK (length(subject) BETWEEN 1 AND 128),
  verified_email text COLLATE "C" NOT NULL,
  UNIQUE (issuer, tenant, subject),
  UNIQUE (organization_id, verified_email),
  UNIQUE (organization_id, id)
);

-- Only initial memberships. The per-firm uniqueness is permanent for this subset.
CREATE TABLE firm_access.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE,
  invitation_id uuid NOT NULL,
  identity_id uuid NOT NULL UNIQUE,
  role text NOT NULL DEFAULT 'administrator' CHECK (role = 'administrator'),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, invitation_id) REFERENCES firm_access.invitations (organization_id, id),
  FOREIGN KEY (organization_id, identity_id) REFERENCES firm_access.identities (organization_id, id)
);

CREATE TABLE firm_access.sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  organization_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  idle_until timestamptz NOT NULL,
  hard_until timestamptz NOT NULL,
  FOREIGN KEY (organization_id, membership_id) REFERENCES firm_access.memberships (organization_id, id)
);

-- Only the trusted verifier may assert these claims. Never grant to an end user.
CREATE FUNCTION firm_access.activate(firm uuid, invite uuid, approval uuid, issuer text, tenant text,
  subject text, email text, expires bigint, digest bytea)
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
    WHERE o.id = firm AND o.partner_id = approved.partner_id AND o.active FOR UPDATE;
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
      AND extract(epoch FROM accepted_at) < expires;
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
REVOKE ALL ON FUNCTION firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bytea) FROM PUBLIC;
COMMIT;
