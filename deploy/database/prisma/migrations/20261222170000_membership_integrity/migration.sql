BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.guard_membership()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.staff_invitation_id IS NOT NULL THEN
      PERFORM FROM firm_access.staff_invitations i JOIN firm_access.identities p
        ON p.organization_id=i.organization_id AND p.id=NEW.identity_id AND p.verified_email=i.work_email
        WHERE i.id=NEW.staff_invitation_id AND i.organization_id=NEW.organization_id
          AND i.accepted_at IS NOT NULL AND i.role=NEW.role;
      IF NOT FOUND THEN RAISE EXCEPTION 'unconfirmed staff membership'; END IF;
    ELSIF NEW.role <> 'administrator' THEN
      RAISE EXCEPTION 'invalid initial role';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' OR current_setting('transaction_isolation') <> 'read committed'
    OR OLD.removed_at IS NOT NULL
    OR (NEW.id,NEW.organization_id,NEW.identity_id,NEW.invitation_id,NEW.staff_invitation_id,NEW.reactivated_at)
      IS DISTINCT FROM
      (OLD.id,OLD.organization_id,OLD.identity_id,OLD.invitation_id,OLD.staff_invitation_id,OLD.reactivated_at)
    THEN RAISE EXCEPTION 'membership history is immutable'; END IF;

  -- Authorized writers take the firm lock first. Take it here too before
  -- counting remaining administrators, with a fresh read-committed snapshot.
  IF OLD.active AND OLD.role='administrator' AND (NOT NEW.active OR NEW.role<>'administrator') THEN
    PERFORM FROM firm_access.organizations WHERE id=OLD.organization_id FOR NO KEY UPDATE;
    IF NOT EXISTS (SELECT FROM firm_access.memberships WHERE organization_id=OLD.organization_id
      AND id<>OLD.id AND active AND role='administrator') THEN
      RAISE EXCEPTION 'last active administrator';
    END IF;
  END IF;
  IF NOT OLD.active AND NEW.active THEN
    NEW.reactivated_at := clock_timestamp();
  ELSIF OLD.active AND NOT NEW.active THEN
    -- change_membership has already retired all outstanding offers.
    -- Preserve the guard for owner maintenance without reclassifying expiry.
    PERFORM FROM firm_access.staff_invitations
      WHERE organization_id=OLD.organization_id AND issuer_id=OLD.id AND retired_at IS NULL
        AND expires_at>clock_timestamp() FOR UPDATE;
    IF FOUND THEN
      PERFORM firm_access.retire_member_offers(OLD.organization_id,OLD.id,clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.guard_membership() FROM PUBLIC;

CREATE FUNCTION firm_access.refresh_access_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF TG_RELID = 'firm_access.memberships'::regclass THEN
    NEW.access_version := gen_random_uuid();
    RETURN NEW;
  END IF;
  UPDATE firm_access.memberships SET access_version=gen_random_uuid()
    WHERE organization_id=NEW.organization_id AND identity_id=NEW.id AND removed_at IS NULL;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION firm_access.refresh_access_version() FROM PUBLIC;

CREATE FUNCTION firm_access.retire_member_offers(firm uuid, member uuid, cutoff timestamp with time zone)
 RETURNS uuid[]
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  WITH retired AS (
    UPDATE firm_access.staff_invitations SET retired_at=cutoff
      WHERE organization_id=firm AND issuer_id=member AND retired_at IS NULL
        AND issued_at<=cutoff AND cutoff<expires_at
      RETURNING id
  )
  SELECT ARRAY(SELECT id FROM retired ORDER BY id)
$$;
REVOKE ALL ON FUNCTION firm_access.retire_member_offers(uuid,uuid,timestamp with time zone) FROM PUBLIC;

CREATE FUNCTION firm_access.membership_ended(digest bytea)
 RETURNS boolean
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT EXISTS (SELECT FROM firm_access.sessions s JOIN firm_access.memberships m
    ON m.organization_id=s.organization_id AND m.id=s.membership_id
    WHERE s.token_hash=digest AND s.membership_ended AND NOT m.active
      AND least(s.idle_until,s.hard_until)>clock_timestamp())
$$;
REVOKE ALL ON FUNCTION firm_access.membership_ended(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.member_directory(digest bytea, expected uuid, included text[])
 RETURNS TABLE(tenant text, member uuid, label text, email text, member_role text, standing text, version uuid)
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  actor uuid;
  home uuid;
BEGIN
  SELECT s.membership_id INTO actor FROM firm_access.sessions s WHERE s.token_hash=digest;
  SELECT a.organization_id INTO home
    FROM firm_access.checked_session(digest,'read-own-profile',actor,false) a;
  IF NOT FOUND THEN RETURN; END IF;
  -- Scope can only narrow access. Record a verified refusal before
  -- reading any other membership, even when a stale control is presented.
  IF NOT firm_access.included_feature(home,included,'membershipManagement')
    OR expected <> actor OR NOT EXISTS (SELECT FROM firm_access.checked_session(digest,'read-staff-directory',home,false)
      WHERE membership_id=actor) THEN
    PERFORM protected_audit.record_membership(actor,NULL,'directory','denied','authority');
    RETURN;
  END IF;
  PERFORM protected_audit.record_membership(actor,NULL,'directory','read','directory');
  RETURN QUERY
    SELECT t.tenant,m.id,coalesce(m.display_name,inv.administrator_name),i.verified_email,m.role,
      CASE WHEN m.removed_at IS NOT NULL THEN 'removed' WHEN m.active THEN 'active' ELSE 'suspended' END,
      m.access_version
    FROM firm_access.memberships m
    JOIN firm_access.identities i ON i.organization_id=m.organization_id AND i.id=m.identity_id
    JOIN firm_access.identity_tenants t ON t.organization_id=i.organization_id
    LEFT JOIN firm_access.invitations inv ON inv.id=m.invitation_id AND inv.organization_id=m.organization_id
    WHERE m.organization_id=home
    ORDER BY coalesce(m.display_name,inv.administrator_name) COLLATE "C",m.id;
END
$$;
REVOKE ALL ON FUNCTION firm_access.member_directory(bytea,uuid,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.fresh_membership_proof(
  digest bytea,
  actor uuid,
  firm uuid,
  policy integer,
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  checked numeric;
BEGIN
    checked := extract(epoch FROM clock_timestamp());
    RETURN EXISTS (SELECT FROM firm_access.sessions s
      JOIN firm_access.memberships m ON m.organization_id=s.organization_id AND m.id=s.membership_id
      JOIN firm_access.identities i ON i.organization_id=m.organization_id AND i.id=m.identity_id
      WHERE s.token_hash=digest AND s.membership_id=actor AND s.organization_id=firm AND s.revoked_at IS NULL
        AND i.issuer=fresh_membership_proof.issuer AND i.tenant=fresh_membership_proof.tenant
        AND i.subject=fresh_membership_proof.subject AND i.verified_email=fresh_membership_proof.email
        AND authenticated>extract(epoch FROM s.started_at) AND authenticated<=checked
        AND authenticated>checked-policy*60 AND checked<expires);
END
$$;
REVOKE ALL ON FUNCTION firm_access.fresh_membership_proof(bytea,uuid,uuid,integer,text,text,text,text,bigint,bigint) FROM PUBLIC;

COMMIT;
