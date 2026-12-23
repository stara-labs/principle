BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.change_membership(
  digest bytea,
  expected uuid,
  target uuid,
  version uuid,
  confirmed_role text,
  request_key uuid,
  op text,
  issuer text,
  tenant text,
  subject text,
  email text,
  authenticated bigint,
  expires bigint,
  included text[])
 RETURNS TABLE(outcome text, notice uuid, firm uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  actor uuid;
  policy integer;
  person firm_access.memberships%ROWTYPE;
  action firm_access.membership_actions%ROWTYPE;
  previous text;
  fresh boolean;
  denial text;
  cancelled uuid[] := '{}';
  revoked integer := 0;
  cutoff timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR op IS NULL
    OR op NOT IN ('suspend','reactivate','remove') THEN RETURN; END IF;

  -- Match staff_action and accept_staff. Discover the lock from the session
  -- alone and reauthorize after waiting. A claimed target never picks a firm.
  SELECT o.id,o.reauthentication_minutes,s.membership_id INTO firm,policy,actor
    FROM firm_access.organizations o JOIN firm_access.sessions s ON s.organization_id=o.id
    WHERE s.token_hash=digest AND s.revoked_at IS NULL AND o.active FOR NO KEY UPDATE OF o;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM firm_access.checked_session(digest,'read-own-profile',actor,false))
    THEN RETURN; END IF;
  IF NOT firm_access.included_feature(firm,included,'membershipManagement')
    OR actor IS DISTINCT FROM expected OR target IS NULL OR target=actor OR request_key IS NULL
    OR NOT EXISTS (SELECT FROM firm_access.memberships m
      WHERE m.organization_id=firm AND m.id=actor AND m.role='administrator') THEN
    PERFORM protected_audit.record_membership(actor,NULL,op,'denied','authority');
    RETURN;
  END IF;
  SELECT m.* INTO person FROM firm_access.memberships m
    JOIN firm_access.identities i ON i.organization_id=m.organization_id AND i.id=m.identity_id
    WHERE m.organization_id=firm AND m.id=target FOR UPDATE OF m FOR SHARE OF i;
  IF NOT FOUND THEN
    PERFORM protected_audit.record_membership(actor,NULL,op,'denied','authority');
    RETURN;
  END IF;
  PERFORM FROM firm_access.sessions WHERE organization_id=firm AND membership_id=target
    AND revoked_at IS NULL FOR UPDATE;
  PERFORM FROM firm_access.staff_invitations WHERE organization_id=firm AND issuer_id=target
    AND retired_at IS NULL FOR UPDATE;
  SELECT a.* INTO action FROM firm_access.membership_actions a
    WHERE a.organization_id=firm AND a.request_id=request_key;
  previous := CASE WHEN person.removed_at IS NOT NULL THEN 'removed'
    WHEN person.active THEN 'active' ELSE 'suspended' END;
  IF NOT EXISTS (SELECT FROM firm_access.checked_session(digest,'read-staff-directory',firm,false)
      WHERE membership_id=actor) THEN
    PERFORM protected_audit.record_membership(actor,NULL,op,'denied','authority');
    RETURN;
  END IF;

  -- A refreshed token is insufficient. Match the signed, current account to
  -- the acting session, including tenant and exact email. Reject same-second
  -- ambiguity, stale auth_time and proof that expired while waiting.
  IF person.role='administrator' THEN
    fresh := firm_access.fresh_membership_proof(digest,actor,firm,policy,issuer,tenant,subject,email,authenticated,expires);
  END IF;
  IF person.role IS DISTINCT FROM confirmed_role OR version IS NULL THEN
    denial := 'confirmation';
  ELSIF fresh IS FALSE THEN
    denial := 'reauthentication';
  ELSIF action.id IS NOT NULL THEN
    IF (action.actor_id,action.target_id,action.prior_version,action.target_role,action.operation)
        IS NOT DISTINCT FROM (actor,target,version,confirmed_role,op) THEN
      PERFORM protected_audit.record_membership(actor,target,op,'replayed','retry',action.id,previous,fresh);
      RETURN QUERY SELECT 'replayed'::text,NULL::uuid,NULL::uuid;
      RETURN;
    END IF;
    denial := 'confirmation';
  ELSIF person.access_version<>version OR previous='removed'
     OR (op='suspend' AND NOT person.active) OR (op='reactivate' AND person.active) THEN
    denial := 'standing';
  ELSIF person.active AND person.role='administrator' AND op IN ('suspend','remove')
    AND NOT EXISTS (SELECT FROM firm_access.memberships m WHERE m.organization_id=firm
      AND m.id<>target AND m.active AND m.role='administrator') THEN
    denial := 'last_admin';
  END IF;
  IF denial IS NOT NULL THEN
    PERFORM protected_audit.record_membership(actor,target,op,'denied',denial,NULL,previous,fresh);
    RETURN;
  END IF;

  BEGIN
    cutoff := clock_timestamp();
    IF op<>'reactivate' THEN
      UPDATE firm_access.sessions SET revoked_at=cutoff,membership_ended=true
        WHERE organization_id=firm AND membership_id=target AND revoked_at IS NULL;
      GET DIAGNOSTICS revoked = ROW_COUNT;
      cancelled := firm_access.retire_member_offers(firm,target,cutoff);
    END IF;
    -- The guard independently enforces terminal removal and last-admin
    -- safety, and records a fresh sign-in cutoff on restoration.
    UPDATE firm_access.memberships SET active=(op='reactivate'),
        removed_at=CASE WHEN op='remove' THEN cutoff END
      WHERE organization_id=firm AND id=target AND access_version=version AND removed_at IS NULL;
    IF NOT FOUND OR EXISTS (SELECT FROM firm_access.staff_invitations
      WHERE id=ANY(cancelled) AND (retired_at IS NULL OR accepted_at IS NOT NULL)) THEN
      RAISE EXCEPTION 'unconfirmed membership transition';
    END IF;
    INSERT INTO firm_access.membership_actions
      (organization_id,actor_id,request_id,target_id,prior_version,target_role,operation)
      VALUES (firm,actor,request_key,target,version,confirmed_role,op)
      RETURNING * INTO STRICT action;
    PERFORM protected_audit.record_membership(actor,target,op,'changed','transition',action.id,
      previous,fresh,revoked,cancelled);
    IF person.role='administrator' THEN notice := action.id; ELSE firm := NULL; END IF;
    outcome := 'changed';
    RETURN NEXT;
  EXCEPTION WHEN OTHERS THEN
    -- Roll back the entire transition and try to preserve a bounded failure
    -- event outside the failed subtransaction. Never expose database errors.
    PERFORM protected_audit.record_membership(actor,target,op,'failed','unavailable',NULL,previous,fresh);
    RETURN QUERY SELECT 'unavailable'::text,NULL::uuid,NULL::uuid;
  END;
END
$$;
REVOKE ALL ON FUNCTION firm_access.change_membership(bytea,uuid,uuid,uuid,text,uuid,text,text,text,text,text,bigint,bigint,text[]) FROM PUBLIC;

COMMIT;
