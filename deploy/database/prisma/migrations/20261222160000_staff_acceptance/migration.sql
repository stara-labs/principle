BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.staff_context(firm uuid, invite uuid, subject text, included text[])
 RETURNS TABLE(organization_id uuid, invitation_id uuid, project text, tenant text, work_email text, label text)
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF NOT firm_access.member_included(firm,included) THEN
    -- No confirmed actor yet. Retain no claimed identifier or recipient.
    PERFORM protected_audit.record_staff_issue(NULL,NULL,NULL,'accept','denied','authority');
    RETURN;
  END IF;
  RETURN QUERY SELECT o.id,i.id,t.project,t.tenant,i.work_email,c.organization_name FROM firm_access.organizations o
    JOIN firm_access.identity_tenants t ON t.organization_id=o.id
    JOIN firm_access.invitations first_offer ON first_offer.organization_id=o.id AND first_offer.consumed_at IS NOT NULL
    JOIN firm_access.initial_checks c ON c.approval_id=first_offer.approval_id
    JOIN firm_access.staff_invitations i ON i.organization_id=o.id
    JOIN firm_access.memberships m ON m.organization_id=o.id AND m.id=i.issuer_id AND m.active
    WHERE o.id=firm AND o.active AND i.id=invite AND i.retired_at IS NULL
      AND i.issued_at<=statement_timestamp() AND i.expires_at>statement_timestamp()
      AND NOT EXISTS (
        SELECT FROM firm_access.identities p LEFT JOIN firm_access.memberships existing
          ON existing.organization_id=p.organization_id AND existing.identity_id=p.id
        WHERE p.organization_id=o.id AND (p.verified_email=i.work_email OR p.subject=staff_context.subject)
          AND (existing.id IS NOT NULL OR p.verified_email<>i.work_email OR p.subject<>staff_context.subject
            OR p.issuer<>'https://securetoken.google.com/' || t.project OR p.tenant<>t.tenant))
      AND EXISTS (SELECT FROM firm_access.staff_actions d WHERE d.organization_id=o.id AND d.invitation_id=i.id
        AND (d.delivery='sent' OR d.sender_ack_at IS NOT NULL));
END
$$;
REVOKE ALL ON FUNCTION firm_access.staff_context(uuid,uuid,text,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.accept_staff(
  firm uuid,
  invite uuid,
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  digest bytea,
  display_name text,
  included text[])
 RETURNS uuid
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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

CREATE FUNCTION firm_access.own_profile(digest bytea, expected uuid, included text[])
 RETURNS TABLE(firm uuid, member uuid, label text, actor_role text, work_email text, display_name text)
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  SELECT a.organization_id,a.membership_id INTO firm,member
    FROM firm_access.checked_session(digest,'read-own-profile',expected,false) a;
  IF NOT FOUND OR NOT firm_access.member_included(firm,included) THEN RETURN; END IF;
  -- Read the role and current profile in a fresh snapshot after the standing
  -- locks. Never return the initial administrator's name for a staff member.
  SELECT c.organization_name,m.role,p.verified_email,
    CASE WHEN m.invitation_id IS NULL THEN m.display_name
      ELSE coalesce(m.display_name,first_offer.administrator_name) END
    INTO label,actor_role,work_email,display_name
    FROM firm_access.memberships m
    JOIN firm_access.identities p ON p.organization_id=m.organization_id AND p.id=m.identity_id
    JOIN firm_access.invitations first_offer ON first_offer.organization_id=m.organization_id
      AND first_offer.consumed_at IS NOT NULL
    JOIN firm_access.initial_checks c ON c.approval_id=first_offer.approval_id
    WHERE m.organization_id=firm AND m.id=member;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION firm_access.own_profile(bytea,uuid,text[]) FROM PUBLIC;

COMMIT;
