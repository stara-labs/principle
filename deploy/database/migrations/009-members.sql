-- Only the explicit migrate-members profile installs 009. The trusted MFA
-- verifier and home reader require separate, independently approved grants.
SET LOCAL ROLE principle_access_owner;
ALTER TABLE firm_access.staff_invitations
  ADD COLUMN accepted_at timestamptz,
  ADD CONSTRAINT staff_acceptance_window CHECK (accepted_at IS NULL OR
    (retired_at IS NOT NULL AND retired_at = accepted_at AND accepted_at >= issued_at AND accepted_at < expires_at));

-- Preserve the initial invitation link on every existing member. The origin
-- is independent of the current role, including after demotion or removal.
ALTER TABLE firm_access.memberships
  DROP CONSTRAINT memberships_organization_id_key,
  DROP CONSTRAINT memberships_role_check,
  ALTER COLUMN invitation_id DROP NOT NULL,
  ADD COLUMN staff_invitation_id uuid UNIQUE,
  ADD COLUMN display_name text,
  ADD COLUMN removed_at timestamptz,
  ADD COLUMN reactivated_at timestamptz,
  ADD CONSTRAINT membership_role CHECK (role IN ('administrator','member')),
  ADD CONSTRAINT membership_origin CHECK (num_nonnulls(invitation_id,staff_invitation_id) = 1),
  ADD CONSTRAINT staff_name CHECK (staff_invitation_id IS NULL OR
    (display_name IS NOT NULL AND length(display_name) BETWEEN 1 AND 128
      AND display_name = btrim(display_name) AND display_name !~ '[[:cntrl:]]')),
  ADD CONSTRAINT removed_inactive CHECK (removed_at IS NULL OR (NOT active AND isfinite(removed_at))),
  ADD CONSTRAINT staff_origin FOREIGN KEY (organization_id,staff_invitation_id)
    REFERENCES firm_access.staff_invitations(organization_id,id);
CREATE UNIQUE INDEX one_initial_membership ON firm_access.memberships (organization_id)
  WHERE invitation_id IS NOT NULL;

CREATE FUNCTION firm_access.guard_membership() RETURNS trigger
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
    -- The existing invalidate_member trigger also revokes every live handle.
    UPDATE firm_access.staff_invitations SET retired_at=statement_timestamp()
      WHERE organization_id=OLD.organization_id AND issuer_id=OLD.id
        AND retired_at IS NULL AND expires_at>statement_timestamp();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.guard_membership() FROM PUBLIC;
CREATE TRIGGER guard_membership BEFORE INSERT OR UPDATE OR DELETE ON firm_access.memberships
  FOR EACH ROW EXECUTE FUNCTION firm_access.guard_membership();

-- Only a matching dispatch can resolve the tenant hint and offer for delivery.
-- These values never come from the browser or the observer role.
CREATE FUNCTION firm_access.staff_delivery(attempt uuid, correlation uuid)
RETURNS TABLE (firm uuid, reference uuid, tenant text, email text)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id,i.id,t.tenant,i.work_email FROM firm_access.staff_actions d
    JOIN firm_access.staff_invitations i ON i.organization_id=d.organization_id AND i.id=d.invitation_id
    JOIN firm_access.organizations o ON o.id=i.organization_id AND o.active
    JOIN firm_access.identity_tenants t ON t.organization_id=o.id
    WHERE d.attempt_id=attempt AND d.id=correlation AND d.delivery='unknown'
      AND d.observed_at IS NULL AND d.sender_ack_at IS NULL AND i.retired_at IS NULL
      AND i.issued_at<=statement_timestamp() AND i.expires_at>statement_timestamp()
$$;
REVOKE ALL ON FUNCTION firm_access.staff_delivery(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) TO principle_staff_issuer;

-- Replace the 003 issuance function in full. Only the recipient collision
-- check changes: an exact identity with no membership can receive an offer.
-- Any membership, including suspended and terminal, still blocks issuance.
CREATE OR REPLACE FUNCTION firm_access.staff_action(digest bytea, firm uuid, request_id_arg uuid,
  op text, target uuid, recipient text)
RETURNS TABLE (reference uuid, expires_at timestamptz, delivery text, dispatch uuid, address text, correlation uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  action firm_access.staff_actions%ROWTYPE;
  prior firm_access.staff_invitations%ROWTYPE;
  actor uuid;
  candidate uuid;
  scope_id uuid;
  minutes integer;
  offer firm_access.staff_invitations%ROWTYPE;
  issued timestamptz;
  expired_action uuid;
BEGIN
  IF op IS NULL OR op NOT IN ('issue','resend','cancel','correct') THEN RETURN; END IF;
  -- Serialize issuance and policy changes per firm. Use the handle only to
  -- discover the lock target. The actual authority check follows the wait.
  SELECT o.invitation_minutes INTO minutes FROM firm_access.organizations o
    JOIN firm_access.sessions s ON s.organization_id = o.id
    WHERE o.id = firm AND s.token_hash = digest AND s.revoked_at IS NULL
    FOR NO KEY UPDATE OF o;
  IF minutes IS NOT NULL THEN
    -- A delivery observation can still hold the expired offer. Wait before
    -- sampling session validity or the new offer's issuance time.
    PERFORM FROM firm_access.staff_actions d JOIN firm_access.staff_invitations i
      ON i.id = d.invitation_id WHERE i.organization_id = firm AND d.delivery = 'unknown'
      AND (i.id = target OR (i.work_email = recipient COLLATE "C" AND i.retired_at IS NULL))
      FOR UPDATE OF d;
    SELECT i.* INTO prior FROM firm_access.staff_invitations i
      WHERE i.organization_id = firm AND i.id = target FOR UPDATE;
    SELECT a.organization_id, a.membership_id INTO scope_id, actor
      FROM firm_access.staff_invitation_actor(digest, firm) a;
  END IF;
  IF actor IS NULL THEN
    -- Independently verify attribution. A profile check never permits issuance.
    -- Attribute a valid session only to its verified home firm, even if
    -- the claimed firm is wrong. Never copy the claimed target into history.
    SELECT s.membership_id INTO candidate FROM firm_access.sessions s
      WHERE s.token_hash = digest AND s.revoked_at IS NULL;
    SELECT a.organization_id, a.membership_id INTO scope_id, actor
      FROM firm_access.checked_session(digest, 'read-own-profile', candidate, false) a;
    BEGIN
      PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, op, 'denied', 'authority');
    EXCEPTION WHEN OTHERS THEN
      PERFORM protected_audit.staff_failure(scope_id, actor, op, NULL, 'denial');
    END;
    RETURN;
  END IF;

  -- Roll back the action and its success receipt as a unit. Keep the
  -- verified standing locks outside this block for failure attribution.
  BEGIN
    issued := clock_timestamp();
    -- Observe expiry on authorized contact, including a retry or a fresh
    -- same-address issue. Never change the offer just to report a denial.
    FOR expired_action IN
      SELECT d.id FROM firm_access.staff_invitations i
        JOIN firm_access.staff_actions d ON d.invitation_id = i.id AND d.organization_id = i.organization_id
        WHERE i.organization_id = scope_id AND i.retired_at IS NULL AND i.expires_at <= issued
          AND (i.id = target OR i.work_email = recipient COLLATE "C")
          AND d.operation IN ('issue','correct')
    LOOP
      PERFORM protected_audit.record_staff_issue(scope_id, actor, expired_action, op, 'expired');
    END LOOP;
    SELECT d.* INTO action FROM firm_access.staff_actions d
      WHERE d.organization_id = scope_id AND d.request_id = request_id_arg;
    IF FOUND THEN
      SELECT i.* INTO STRICT offer FROM firm_access.staff_invitations i WHERE i.id = action.invitation_id;
      IF action.actor_id <> actor OR action.operation <> op OR action.target_id IS DISTINCT FROM target
        OR (CASE WHEN op IN ('issue','correct') THEN offer.work_email END) IS DISTINCT FROM recipient COLLATE "C" THEN
        PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, op, 'denied', 'conflict');
        RETURN;
      END IF;
      PERFORM protected_audit.record_staff_issue(scope_id, actor, action.id, op, 'replayed');
      RETURN QUERY SELECT offer.id, offer.expires_at, action.delivery, NULL::uuid, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    IF request_id_arg IS NULL OR (op = 'issue') <> (target IS NULL)
      OR (op <> 'issue' AND (prior.id IS NULL OR prior.retired_at IS NOT NULL OR prior.expires_at <= issued))
      OR (op IN ('resend','cancel') AND recipient IS NOT NULL)
      OR (op = 'resend' AND EXISTS (SELECT FROM firm_access.staff_actions d
        WHERE d.invitation_id = prior.id AND d.delivery = 'unknown')) THEN
      PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, op, 'denied', 'conflict');
      RETURN;
    END IF;

    IF op IN ('issue','correct') THEN
      IF recipient IS NULL OR length(recipient) > 254
        OR length(split_part(recipient, '@', 1)) > 64
        OR recipient COLLATE "C" !~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
        OR EXISTS (SELECT FROM firm_access.identities p JOIN firm_access.memberships m
          ON m.organization_id=p.organization_id AND m.identity_id=p.id
          WHERE p.organization_id = scope_id AND p.verified_email = recipient)
        OR EXISTS (SELECT FROM firm_access.staff_invitations i WHERE i.organization_id = scope_id
          AND i.work_email = recipient AND i.retired_at IS NULL AND i.expires_at > issued) THEN
        PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, op, 'denied', 'recipient_or_request');
        RETURN;
      END IF;
      UPDATE firm_access.staff_invitations i SET retired_at = issued
        WHERE i.organization_id = scope_id AND i.work_email = recipient AND i.retired_at IS NULL AND i.expires_at <= issued;
      INSERT INTO firm_access.staff_invitations (organization_id, issuer_id, work_email, issued_at, expires_at)
        VALUES (scope_id, actor, recipient, issued, issued + make_interval(mins => minutes))
        RETURNING * INTO STRICT offer;
    ELSE
      offer := prior;
    END IF;
    IF op IN ('cancel','correct') THEN
      UPDATE firm_access.staff_invitations SET retired_at = issued WHERE id = prior.id;
    END IF;

    INSERT INTO firm_access.staff_actions
      (organization_id, actor_id, request_id, operation, target_id, invitation_id, attempt_id, delivery)
      VALUES (scope_id, actor, request_id_arg, op, target, offer.id,
        CASE WHEN op <> 'cancel' THEN gen_random_uuid() END,
        CASE WHEN op <> 'cancel' THEN 'unknown' END)
      RETURNING * INTO STRICT action;
    PERFORM protected_audit.record_staff_issue(scope_id, actor, action.id, op,
      CASE op WHEN 'cancel' THEN 'cancelled' WHEN 'resend' THEN 'resend_requested'
        WHEN 'correct' THEN 'corrected' ELSE 'created' END);
    RETURN QUERY SELECT offer.id, offer.expires_at, action.delivery, action.attempt_id,
      CASE WHEN action.attempt_id IS NOT NULL THEN offer.work_email END,
      CASE WHEN action.attempt_id IS NOT NULL THEN action.id END;
  EXCEPTION WHEN OTHERS THEN
    PERFORM protected_audit.staff_failure(scope_id, actor, op, NULL, 'command');
    RETURN;
  END;
END
$$;

GRANT SELECT (staff_invitation_id) ON firm_access.memberships TO principle_audit_owner;
GRANT SELECT (id,organization_id,accepted_at,work_email) ON firm_access.staff_invitations TO principle_audit_owner;
SET LOCAL ROLE principle_audit_owner;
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
      AND action = 'session.start' AND outcome = 'signed_in')),
  ADD CONSTRAINT events_reason_check CHECK (
    (source='firm_access.sign_in' AND reason='verified_return')
    OR (source='firm_access.accept_staff' AND reason='staff_onboarding')
    OR (source='firm_access.organization_entry' AND reason IN ('staff_onboarding','initial_administrator_onboarding'))
    OR (source IN ('firm_access.provision','firm_access.activate') AND reason='initial_administrator_onboarding'));

ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT staff_issuance_operation_check,
  DROP CONSTRAINT staff_issuance_reason_check,
  ADD CONSTRAINT staff_issuance_reason_check CHECK (reason IN ('authority','conflict','recipient_or_request')
    OR (operation='accept' AND outcome='denied' AND reason='unconfirmed')),
  ADD CONSTRAINT staff_issuance_operation_check CHECK (
    operation IN ('issue','resend','cancel','correct','list','check') OR (operation='accept' AND outcome='denied'));

CREATE FUNCTION protected_audit.record_staff_acceptance(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT gen_random_uuid(),m.organization_id,i.id,m.id,p.verified_email,m.role,'firm_access.accept_staff',
    'invitation.accept_activate_and_start_session','staff_onboarding','activated'
    FROM firm_access.memberships m JOIN firm_access.identities p
      ON p.id=m.identity_id AND p.organization_id=m.organization_id
    JOIN firm_access.staff_invitations i ON i.organization_id=m.organization_id AND i.id=m.staff_invitation_id
    JOIN firm_access.sessions s ON s.membership_id=m.id AND s.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role='member' AND i.work_email=p.verified_email AND i.accepted_at=s.started_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'activation unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_staff_acceptance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_staff_acceptance(uuid) TO principle_access_owner;

CREATE OR REPLACE FUNCTION protected_audit.record_entry(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT gen_random_uuid(),m.organization_id,coalesce(m.invitation_id,m.staff_invitation_id),m.id,p.verified_email,m.role,
    'firm_access.organization_entry','organization.enter',
    CASE WHEN m.invitation_id IS NULL THEN 'staff_onboarding' ELSE 'initial_administrator_onboarding' END,'entered'
    FROM firm_access.memberships m JOIN firm_access.identities p
      ON p.id=m.identity_id AND p.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role IN ('administrator','member');
  IF NOT FOUND THEN RAISE EXCEPTION 'entry unavailable'; END IF;
END
$$;

CREATE OR REPLACE FUNCTION protected_audit.record_return(member uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.events
    (receipt_id,organization_id,invitation_id,actor_id,verified_email,actor_role,source,action,reason,outcome)
  SELECT gen_random_uuid(),m.organization_id,coalesce(m.invitation_id,m.staff_invitation_id),m.id,i.verified_email,m.role,
    'firm_access.sign_in','session.start','verified_return','signed_in'
    FROM firm_access.memberships m JOIN firm_access.identities i
      ON i.id=m.identity_id AND i.organization_id=m.organization_id
    WHERE m.id=member AND m.active AND m.role IN ('administrator','member');
  IF NOT FOUND THEN RAISE EXCEPTION 'sign-in unavailable'; END IF;
END
$$;

SET LOCAL ROLE principle_access_owner;
-- The host supplies its resolved rollout, never a browser claim. Only an
-- explicit all-firm setting is unrestricted. A missing scope cannot opt in.
CREATE FUNCTION firm_access.member_included(firm uuid, included text[])
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT (included = ARRAY['all'] OR firm::text = ANY(included)) IS TRUE
$$;
REVOKE ALL ON FUNCTION firm_access.member_included(uuid,text[]) FROM PUBLIC;

-- Only the trusted verifier can access the exact recipient. Require a sent
-- or acknowledged attempt for this very offer. A later failed resend cannot
-- erase an earlier successful handoff.
CREATE FUNCTION firm_access.staff_context(firm uuid, invite uuid, subject text, included text[])
RETURNS TABLE (organization_id uuid,invitation_id uuid,project text,tenant text,work_email text,label text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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

-- Only the verifier checks managed MFA and current standing. Use the same
-- firm lock as issuance and cancellation. No provider call spans a DB lock.
CREATE FUNCTION firm_access.accept_staff(firm uuid,invite uuid,issuer text,tenant text,subject text,email text,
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
    PERFORM FROM firm_access.organizations WHERE id=firm AND active FOR NO KEY UPDATE;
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

CREATE FUNCTION firm_access.own_profile(digest bytea,expected uuid,included text[])
RETURNS TABLE (firm uuid,member uuid,label text,actor_role text,work_email text,display_name text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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

CREATE FUNCTION firm_access.organization_entry_with_members(digest bytea,included text[])
RETURNS TABLE (firm uuid,member uuid,label text,actor_role text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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

-- Both sign-in paths retain 007 rotation and replay checks. Reactivation
-- additionally requires proof newer than the restored standing.
CREATE FUNCTION firm_access.rotate_session(issuer text, tenant text, subject text, email text,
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
    WHERE o.active AND t.tenant=rotate_session.tenant AND 'https://securetoken.google.com/' || t.project=issuer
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
CREATE OR REPLACE FUNCTION firm_access.sign_in(issuer text, tenant text, subject text, email text,
    authenticated bigint, expires bigint, digest bytea)
RETURNS uuid LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT firm_access.rotate_session(issuer,tenant,subject,email,authenticated,expires,digest,ARRAY[]::text[])
$$;
CREATE FUNCTION firm_access.sign_in_with_members(issuer text, tenant text, subject text, email text,
    authenticated bigint, expires bigint, digest bytea, included text[])
RETURNS uuid LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT firm_access.rotate_session(issuer,tenant,subject,email,authenticated,expires,digest,included)
$$;
REVOKE ALL ON FUNCTION firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[]) FROM PUBLIC;
RESET ROLE;
