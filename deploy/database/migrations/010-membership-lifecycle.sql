-- Protected candidate only. Install after 009. No customer role receives
-- grants here. The actor's verified session always determines the firm.
SET LOCAL ROLE principle_access_owner;
ALTER TABLE firm_access.organizations
  ADD COLUMN reauthentication_minutes integer NOT NULL DEFAULT 10
  CHECK (reauthentication_minutes BETWEEN 1 AND 10);
ALTER TABLE firm_access.sessions
  ADD COLUMN membership_ended boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT membership_cutoff CHECK (NOT membership_ended OR revoked_at IS NOT NULL);
ALTER TABLE firm_access.memberships
  ADD COLUMN access_version uuid NOT NULL DEFAULT gen_random_uuid();

-- An administrator may have joined through a staff invitation. Preserve
-- the original entry signature and grants, but resolve the firm label from
-- the consumed first offer rather than requiring it to belong to the actor.
-- As in sign_in, an empty member scope admits only current administrators.
CREATE OR REPLACE FUNCTION firm_access.organization_entry(digest bytea)
RETURNS TABLE (firm uuid, member uuid, label text, actor_role text)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT firm,member,label,actor_role
    FROM firm_access.organization_entry_with_members(digest,ARRAY[]::text[])
$$;

-- Use the post-lock instant of the transition for every invited address.
-- Only rows actually retired by this operation belong in the receipt.
CREATE FUNCTION firm_access.retire_member_offers(firm uuid, member uuid, cutoff timestamptz)
RETURNS uuid[] LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH retired AS (
    UPDATE firm_access.staff_invitations SET retired_at=cutoff
      WHERE organization_id=firm AND issuer_id=member AND retired_at IS NULL
        AND issued_at<=cutoff AND cutoff<expires_at
      RETURNING id
  )
  SELECT ARRAY(SELECT id FROM retired ORDER BY id)
$$;
REVOKE ALL ON FUNCTION firm_access.retire_member_offers(uuid,uuid,timestamptz) FROM PUBLIC;

-- Preserve the 009 origin, immutable-history and final administrator
-- protections. A direct transition also samples cancellation after waiting.
CREATE OR REPLACE FUNCTION firm_access.guard_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
-- Prevent stale confirmations, including state changes that return to
-- the original status. A verified address replacement also needs a new review.
CREATE FUNCTION firm_access.refresh_access_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
CREATE TRIGGER refresh_member_version BEFORE UPDATE OF active, removed_at, role, display_name ON firm_access.memberships
  FOR EACH ROW EXECUTE FUNCTION firm_access.refresh_access_version();
CREATE TRIGGER refresh_address_version AFTER UPDATE OF verified_email ON firm_access.identities
  FOR EACH ROW WHEN (OLD.verified_email IS DISTINCT FROM NEW.verified_email)
  EXECUTE FUNCTION firm_access.refresh_access_version();

-- A successful command has exactly one immutable receipt reference. Only
-- the initiating call can dispatch a notice. An absent observation is unknown.
CREATE TABLE firm_access.membership_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  target_id uuid NOT NULL,
  prior_version uuid NOT NULL,
  target_role text NOT NULL CHECK (target_role IN ('administrator','member')),
  operation text NOT NULL CHECK (operation IN ('suspend','reactivate','remove')),
  UNIQUE (organization_id,request_id),
  UNIQUE (organization_id,target_id,prior_version),
  FOREIGN KEY (organization_id,actor_id) REFERENCES firm_access.memberships (organization_id,id),
  FOREIGN KEY (organization_id,target_id) REFERENCES firm_access.memberships (organization_id,id),
  CHECK (actor_id <> target_id)
);
REVOKE ALL ON firm_access.membership_actions FROM PUBLIC;

GRANT SELECT (removed_at) ON firm_access.memberships TO principle_audit_owner;
SET LOCAL ROLE principle_audit_owner;
-- Extend the 009 core event allowlist, retaining the existing two-year
-- UTC retention and case hold contract for the receipt and its detail.
ALTER TABLE protected_audit.events DROP CONSTRAINT events_check, DROP CONSTRAINT events_reason_check,
  ADD CONSTRAINT events_check CHECK (
    (source = 'firm_access.provision' AND actor_role = 'provisioning_operator'
      AND action = 'organization.provision_and_invite' AND outcome IN ('created', 'replaced', 'replayed'))
    OR (source = 'firm_access.activate' AND actor_role = 'administrator'
      AND action = 'invitation.accept_activate_and_start_session' AND outcome = 'activated')
    OR (source = 'firm_access.accept_staff' AND actor_role = 'member'
      AND action = 'invitation.accept_activate_and_start_session' AND outcome = 'activated')
    OR (source = 'firm_access.organization_entry' AND actor_role IN ('administrator','member')
      AND action = 'organization.enter' AND outcome = 'entered')
    OR (source = 'firm_access.sign_in' AND actor_role IN ('administrator','member')
      AND action = 'session.start' AND outcome = 'signed_in')
    OR (source='firm_access.membership' AND actor_role IN ('administrator','member')
      AND (actor_role='administrator' OR outcome='denied')
      AND ((action='membership.directory' AND outcome IN ('denied','read'))
        OR (action IN ('membership.suspend','membership.reactivate','membership.remove')
          AND outcome IN ('changed','replayed','denied','failed'))))),
  ADD CONSTRAINT events_reason_check CHECK (
    (source='firm_access.membership' AND reason='membership_management')
    OR (source='firm_access.sign_in' AND reason='verified_return')
    OR (source='firm_access.accept_staff' AND reason='staff_onboarding')
    OR (source='firm_access.organization_entry' AND reason IN ('staff_onboarding','initial_administrator_onboarding'))
    OR (source IN ('firm_access.provision','firm_access.activate') AND reason='initial_administrator_onboarding'));

CREATE TABLE protected_audit.membership_effects (
  receipt_id uuid PRIMARY KEY REFERENCES protected_audit.events ON DELETE CASCADE,
  action_id uuid,
  target_id uuid,
  target_role text CHECK (target_role IN ('administrator','member')),
  target_email text COLLATE "C",
  prior_state text CHECK (prior_state IN ('active','suspended','removed')),
  resulting_state text CHECK (resulting_state IN ('active','suspended','removed')),
  reason text NOT NULL CHECK (reason IN
    ('authority','directory','standing','reauthentication','confirmation','last_admin','transition','retry','unavailable')),
  reauthenticated boolean,
  sessions_revoked integer NOT NULL CHECK (sessions_revoked >= 0),
  invitations_cancelled uuid[] NOT NULL,
  notification_required boolean NOT NULL
);
CREATE UNIQUE INDEX one_required_membership_notice ON protected_audit.membership_effects (action_id)
  WHERE notification_required;
CREATE TABLE protected_audit.membership_notices (
  receipt_id uuid PRIMARY KEY REFERENCES protected_audit.membership_effects ON DELETE CASCADE,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('accepted','failed','unknown'))
);
REVOKE ALL ON protected_audit.membership_effects, protected_audit.membership_notices FROM PUBLIC;

CREATE FUNCTION protected_audit.record_membership(actor uuid, target uuid, op text,
    verdict text, cause text, change_id uuid DEFAULT NULL, prior text DEFAULT NULL,
    fresh boolean DEFAULT NULL, revoked integer DEFAULT 0, cancelled uuid[] DEFAULT '{}')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  receipt uuid := gen_random_uuid();
  firm uuid;
BEGIN
  -- Actor and target are immutable Membership IDs. Resolve both historical
  -- addresses here. Never snapshot claims, request fields or foreign targets.
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT receipt,m.organization_id,coalesce(m.invitation_id,m.staff_invitation_id),m.id,i.verified_email,
    m.role,'firm_access.membership','membership.' || op,'membership_management',verdict
    FROM firm_access.memberships m JOIN firm_access.identities i
      ON i.organization_id=m.organization_id AND i.id=m.identity_id
    WHERE m.id=actor AND m.active AND (m.role='administrator' OR verdict='denied')
    RETURNING organization_id INTO STRICT firm;

  INSERT INTO protected_audit.membership_effects
    (receipt_id,action_id,target_id,target_role,target_email,prior_state,resulting_state,reason,
      reauthenticated,sessions_revoked,invitations_cancelled,notification_required)
  SELECT receipt,change_id,m.id,m.role,i.verified_email,prior,
    CASE WHEN m.removed_at IS NOT NULL THEN 'removed' WHEN m.active THEN 'active'
         WHEN m.id IS NOT NULL THEN 'suspended' END,
    cause,fresh,revoked,cancelled,verdict='changed' AND coalesce(m.role='administrator',false)
    FROM (SELECT firm AS id) f LEFT JOIN firm_access.memberships m
      ON m.organization_id=f.id AND m.id=target
    LEFT JOIN firm_access.identities i ON i.organization_id=m.organization_id AND i.id=m.identity_id
    WHERE target IS NULL OR i.id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing scoped membership'; END IF;
END
$$;

-- Only the server-side notification adapter observes an outcome. A timeout
-- or lost response never triggers a second dispatch or restores access.
CREATE FUNCTION protected_audit.observe_membership_notice(reference uuid, verdict text)
RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.membership_notices(receipt_id,outcome)
    SELECT receipt_id,verdict FROM protected_audit.membership_effects
      WHERE action_id=reference AND notification_required
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_membership(uuid,uuid,text,text,text,uuid,text,boolean,integer,uuid[]),
  protected_audit.observe_membership_notice(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_membership(uuid,uuid,text,text,text,uuid,text,boolean,integer,uuid[])
  TO principle_access_owner;

SET LOCAL ROLE principle_access_owner;
-- Distinguish only a known, otherwise-current handle cut off by a change.
-- An unknown cookie, outage or ordinary expiry cannot establish access loss.
CREATE FUNCTION firm_access.membership_ended(digest bytea)
RETURNS boolean LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM firm_access.sessions s JOIN firm_access.memberships m
    ON m.organization_id=s.organization_id AND m.id=s.membership_id
    WHERE s.token_hash=digest AND s.membership_ended AND NOT m.active
      AND least(s.idle_until,s.hard_until)>clock_timestamp())
$$;

CREATE FUNCTION firm_access.member_directory(digest bytea, expected uuid, included text[])
RETURNS TABLE (tenant text, member uuid, label text, email text, member_role text, standing text, version uuid)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
  IF NOT firm_access.member_included(home,included)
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

-- Internal predicate shared by sensitive membership commands. Callers
-- supply the locked current policy, after session and authority checks.
CREATE FUNCTION firm_access.fresh_membership_proof(digest bytea, actor uuid, firm uuid, policy integer,
    issuer text, tenant text, subject text, email text, authenticated bigint, expires bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION firm_access.fresh_membership_proof(bytea,uuid,uuid,integer,text,text,text,text,bigint,bigint)
  FROM PUBLIC;

-- Only the trusted MFA verifier can supply a verified proof. Its network
-- checks finish before this single autocommit statement takes any locks.
CREATE FUNCTION firm_access.change_membership(digest bytea, expected uuid, target uuid, version uuid,
    confirmed_role text, request_key uuid, op text, issuer text, tenant text, subject text, email text,
    authenticated bigint, expires bigint, included text[])
RETURNS TABLE (outcome text, notice uuid, firm uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
  IF NOT firm_access.member_included(firm,included)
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
REVOKE ALL ON FUNCTION firm_access.member_directory(bytea,uuid,text[]),
  firm_access.change_membership(bytea,uuid,uuid,uuid,text,uuid,text,text,text,text,text,bigint,bigint,text[]),
  firm_access.membership_ended(bytea) FROM PUBLIC;
RESET ROLE;
