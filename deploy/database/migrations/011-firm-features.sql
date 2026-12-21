-- The environment owner controls release and operator assignments independently
-- of the panel. The migration authorizes no operators and enables no features.
SET LOCAL ROLE principle_access_owner;
CREATE TABLE firm_access.feature_releases (
  feature text COLLATE "C" PRIMARY KEY CHECK (feature IN ('staffInvitations','memberEntry','membershipManagement')),
  released boolean NOT NULL DEFAULT false
);
INSERT INTO firm_access.feature_releases (feature)
  VALUES ('staffInvitations'), ('memberEntry'), ('membershipManagement');

CREATE TABLE firm_access.feature_operators (
  actor_id uuid NOT NULL REFERENCES firm_access.operators (actor_id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES firm_access.organizations,
  PRIMARY KEY (actor_id,organization_id)
);
CREATE TABLE firm_access.firm_features (
  organization_id uuid NOT NULL REFERENCES firm_access.organizations,
  feature text COLLATE "C" NOT NULL REFERENCES firm_access.feature_releases,
  enabled boolean NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (organization_id,feature)
);
REVOKE ALL ON firm_access.feature_releases, firm_access.feature_operators, firm_access.firm_features FROM PUBLIC;

SET LOCAL ROLE principle_audit_owner;
-- Keep the event-time identity after an assignment or login disappears.
-- Feature decisions have no invitation or membership as their subject.
CREATE TABLE protected_audit.feature_events (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid NOT NULL REFERENCES firm_access.organizations,
  actor_id uuid NOT NULL,
  verified_email text COLLATE "C" NOT NULL,
  feature text COLLATE "C" NOT NULL CHECK (feature IN ('staffInvitations','memberEntry','membershipManagement')),
  previous_enabled boolean NOT NULL,
  enabled boolean NOT NULL,
  reason text NOT NULL CHECK (reason IN ('approved_rollout','support_request','incident_response')),
  outcome text NOT NULL CHECK (outcome IN ('changed','denied')),
  CHECK ((outcome='changed') = (previous_enabled<>enabled))
);
REVOKE ALL ON protected_audit.feature_events FROM PUBLIC;

CREATE FUNCTION protected_audit.record_feature(firm uuid, actor uuid, name text,
    prior boolean, resulting boolean, purpose text, verdict text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO protected_audit.feature_events
    (organization_id,actor_id,verified_email,feature,previous_enabled,enabled,reason,outcome)
  SELECT firm,o.actor_id,o.verified_email,name,prior,resulting,purpose,verdict
    FROM firm_access.operators o
    JOIN pg_roles r ON r.oid=o.login_oid AND r.rolname=o.login_name
    WHERE r.rolname=session_user AND o.actor_id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'feature receipt unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_feature(uuid,uuid,text,boolean,boolean,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_feature(uuid,uuid,text,boolean,boolean,text,text) TO principle_access_owner;

-- Include feature receipts in the same core hold, expiration and purge
-- accounting as 003. Preserve the custodians, cutoff and lock protocol.
CREATE OR REPLACE FUNCTION protected_audit.change_hold(firm uuid, case_ref uuid, receipt uuid, evidence text, operation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := protected_audit.authorize_retention(firm, false);
BEGIN
  IF operation = 'hold' THEN
    UPDATE protected_audit.case_targets SET held_at = clock_timestamp()
      WHERE organization_id = firm AND case_id = case_ref AND receipt_id = receipt AND tier = evidence
        AND hold_actor = actor AND held_at IS NULL AND clock_timestamp() < hold_before
        AND ((evidence = 'core' AND EXISTS (SELECT FROM protected_audit.events
                WHERE organization_id = firm AND receipt_id = receipt
              UNION ALL SELECT FROM protected_audit.staff_issuance
                WHERE organization_id = firm AND receipt_id = receipt
              UNION ALL SELECT FROM protected_audit.staff_failures
                WHERE organization_id = firm AND receipt_id = receipt
              UNION ALL SELECT FROM protected_audit.feature_events
                WHERE organization_id = firm AND receipt_id = receipt))
          OR (evidence = 'supplementary' AND EXISTS (SELECT FROM protected_audit.diagnostics
                WHERE organization_id = firm AND receipt_id = receipt)));
  ELSIF operation = 'release' THEN
    UPDATE protected_audit.case_targets SET released_at = clock_timestamp()
      WHERE organization_id = firm AND case_id = case_ref AND receipt_id = receipt AND tier = evidence
        AND release_actor = actor AND held_at IS NOT NULL AND released_at IS NULL;
  ELSE
    RAISE insufficient_privilege;
  END IF;
  IF NOT FOUND THEN
    RAISE insufficient_privilege;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION protected_audit.purge(firm uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  actor uuid := protected_audit.authorize_retention(firm, true);
  as_of constant timestamptz := statement_timestamp();
  core_count bigint;
  detail_count bigint;
  removed bigint;
BEGIN
  BEGIN
    DELETE FROM protected_audit.diagnostics d
      WHERE d.organization_id = firm AND d.occurred_at + interval '90 days' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = d.receipt_id AND h.tier = 'supplementary'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS detail_count = ROW_COUNT;

    DELETE FROM protected_audit.events e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS core_count = ROW_COUNT;

    DELETE FROM protected_audit.staff_issuance e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS removed = ROW_COUNT;
    core_count := core_count + removed;

    DELETE FROM protected_audit.staff_failures e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS removed = ROW_COUNT;
    core_count := core_count + removed;

    DELETE FROM protected_audit.feature_events e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS removed = ROW_COUNT;
    core_count := core_count + removed;

    DELETE FROM protected_audit.case_targets WHERE organization_id = firm
      AND ((held_at IS NULL AND hold_before <= as_of)
        OR released_at + interval '2 years' <= as_of);
    DELETE FROM protected_audit.purges WHERE organization_id = firm AND cutoff + interval '2 years' <= as_of;
    INSERT INTO protected_audit.purges (organization_id, actor_id, cutoff, core_deleted, supplementary_deleted)
      VALUES (firm, actor, as_of, core_count, detail_count);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'audit purge failed';
  END;
END
$$;

SET LOCAL ROLE principle_access_owner;
-- Neither an IAP identity alone nor a valid cookie on another named
-- connection can authorize changes. Lock both bindings until commit.
CREATE FUNCTION firm_access.feature_session(key bytea)
RETURNS firm_access.operator_sessions LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
BEGIN
  SELECT s.* INTO login FROM firm_access.operator_sessions s
    JOIN firm_access.operators o ON o.actor_id=s.actor_id
    JOIN pg_roles r ON r.oid=o.login_oid AND r.rolname=o.login_name
    WHERE s.digest=key AND s.revoked_at IS NULL AND r.rolname=session_user
    FOR SHARE OF s,o;
  IF NOT FOUND OR clock_timestamp()<login.mfa_at OR clock_timestamp()>=login.expires_at
    OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'operator unavailable';
  END IF;
  RETURN login;
END
$$;

-- Match the stable ID to the verified label. An onboarding assignment
-- alone never grants feature management. A null target selects the list.
CREATE FUNCTION firm_access.assigned_firms(actor uuid, target uuid)
RETURNS TABLE (firm uuid, label text) LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT f.id,c.organization_name
    FROM firm_access.feature_operators a
    JOIN firm_access.organizations f ON f.id=a.organization_id AND f.active
    JOIN firm_access.invitations i ON i.organization_id=f.id AND i.cancelled_at IS NULL
    JOIN firm_access.initial_checks c ON c.approval_id=i.approval_id
    WHERE a.actor_id=actor AND (target IS NULL OR f.id=target)
    FOR SHARE OF a,f,i,c
$$;
REVOKE ALL ON FUNCTION firm_access.feature_session(bytea), firm_access.assigned_firms(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.panel_features(digest bytea)
RETURNS TABLE (firm uuid,label text,feature text,released boolean,enabled boolean,version uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE := firm_access.feature_session(digest);
BEGIN
  RETURN QUERY
    SELECT f.firm,f.label,r.feature,r.released,r.released AND coalesce(s.enabled,false),s.version
      FROM firm_access.assigned_firms(login.actor_id,NULL) f
      CROSS JOIN firm_access.feature_releases r
      LEFT JOIN firm_access.firm_features s ON s.organization_id=f.firm AND s.feature=r.feature
      ORDER BY f.label COLLATE "C",f.firm,r.feature;
  IF clock_timestamp()>=login.expires_at THEN RAISE EXCEPTION 'operator unavailable'; END IF;
END
$$;

CREATE FUNCTION firm_access.panel_set_feature(digest bytea,firm uuid,feature text,
    enabled boolean,expected uuid,reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE := firm_access.feature_session(digest);
  available boolean;
  prior boolean;
  current_version uuid;
  changed boolean := false;
BEGIN
  IF firm IS NULL OR enabled IS NULL OR reason IS NULL
    OR reason NOT IN ('approved_rollout','support_request','incident_response') THEN RETURN false; END IF;
  PERFORM FROM firm_access.assigned_firms(login.actor_id,firm);
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT r.released INTO available FROM firm_access.feature_releases r
    WHERE r.feature=panel_set_feature.feature FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Absence means off. Keep disabled rows with fresh versions so an older
  -- confirmation stays stale even after enabling and disabling again.
  SELECT s.enabled,s.version INTO prior,current_version FROM firm_access.firm_features s
    WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature FOR UPDATE;
  prior := coalesce(prior,false);
  IF available AND expected IS NOT DISTINCT FROM current_version AND prior<>enabled THEN
    IF current_version IS NULL THEN
      -- Only one simultaneous first enable can create the row.
      INSERT INTO firm_access.firm_features (organization_id,feature,enabled)
        VALUES (firm,feature,enabled) ON CONFLICT DO NOTHING;
      changed := FOUND;
      IF NOT changed THEN
        -- Snapshot the winner's committed state in the refusal receipt.
        SELECT s.enabled INTO STRICT prior FROM firm_access.firm_features s
          WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature FOR SHARE;
      END IF;
    ELSE
      UPDATE firm_access.firm_features s SET enabled=panel_set_feature.enabled,version=gen_random_uuid()
        WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature;
      changed := FOUND;
    END IF;
  END IF;

  PERFORM protected_audit.record_feature(firm,login.actor_id,feature,prior,
    CASE WHEN changed THEN enabled ELSE prior END,reason,CASE WHEN changed THEN 'changed' ELSE 'denied' END);
  -- A wait for a competing decision or its receipt can outlast the MFA session.
  IF clock_timestamp()>=login.expires_at THEN RAISE EXCEPTION 'operator unavailable'; END IF;
  RETURN changed;
END
$$;
REVOKE ALL ON FUNCTION firm_access.panel_features(bytea),
  firm_access.panel_set_feature(bytea,uuid,text,boolean,uuid,text) FROM PUBLIC;
RESET ROLE;

-- On a managed database, no startup scope (even 'all') can override a
-- withdrawal. Hold the release and firm decisions through the caller's
-- transaction. A contended decision denies this request without waiting
-- past the session or proof deadline.
SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.feature_enabled(firm uuid, name text)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM FROM firm_access.feature_releases r WHERE r.feature=name AND r.released FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM FROM firm_access.firm_features f
    WHERE f.organization_id=firm AND f.feature=name AND f.enabled FOR SHARE NOWAIT;
  RETURN FOUND;
EXCEPTION WHEN lock_not_available THEN
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION firm_access.feature_enabled(uuid,text) FROM PUBLIC;

-- The protected host can further restrict each release to specific firms.
-- The SQL entry point fixes the feature name, never the client or a scope element.
CREATE FUNCTION firm_access.included_feature(firm uuid, included text[], name text)
RETURNS boolean LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT (included=ARRAY['all'] OR firm::text=ANY(included)) IS TRUE
    AND firm_access.feature_enabled(firm,name)
$$;
REVOKE ALL ON FUNCTION firm_access.included_feature(uuid,text[],text) FROM PUBLIC;

-- Migration 009 uses this private predicate for verification, acceptance,
-- profile, entry and sign-in. The two 010 management checks below now name
-- their own feature so disabling member entry never blocks offboarding.
CREATE OR REPLACE FUNCTION firm_access.member_included(firm uuid, included text[])
RETURNS boolean LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT firm_access.included_feature(firm,included,'memberEntry')
$$;

-- Both the pending list and every invitation command already use this
-- predicate and record their own denial against the verified actor.
CREATE OR REPLACE FUNCTION firm_access.staff_invitation_actor(digest bytea, firm uuid)
RETURNS TABLE (organization_id uuid, membership_id uuid)
LANGUAGE sql STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id,c.membership_id
    FROM firm_access.checked_session(digest,'invite-staff',firm,false) c
    WHERE firm_access.feature_enabled(c.organization_id,'staffInvitations')
$$;

-- A synthetic invitation without member entry has no join link. A withdrawn
-- invitation rollout cannot supply a destination, even for a pending dispatch.
CREATE OR REPLACE FUNCTION firm_access.staff_delivery(attempt uuid, correlation uuid)
RETURNS TABLE (firm uuid, reference uuid, tenant text, email text)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id,i.id,CASE WHEN firm_access.feature_enabled(o.id,'memberEntry') THEN t.tenant END,i.work_email
    FROM firm_access.staff_actions d
    JOIN firm_access.staff_invitations i ON i.organization_id=d.organization_id AND i.id=d.invitation_id
    JOIN firm_access.organizations o ON o.id=i.organization_id AND o.active
    JOIN firm_access.identity_tenants t ON t.organization_id=o.id
    WHERE d.attempt_id=attempt AND d.id=correlation AND d.delivery='unknown'
      AND d.observed_at IS NULL AND d.sender_ack_at IS NULL AND i.retired_at IS NULL
      AND i.issued_at<=statement_timestamp() AND i.expires_at>statement_timestamp()
      AND firm_access.feature_enabled(o.id,'staffInvitations')
$$;

-- Return the decisions alongside the authorized entry in one round trip.
-- Restricted to the home login during a separately authorized cutover.
CREATE FUNCTION firm_access.organization_features(digest bytea, included text[])
RETURNS TABLE (firm uuid, member uuid, label text, actor_role text,
  invitations boolean, profiles boolean, management boolean)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.firm,e.member,e.label,e.actor_role,
    e.actor_role='administrator' AND firm_access.feature_enabled(e.firm,'staffInvitations'),
    firm_access.member_included(e.firm,included),
    e.actor_role='administrator' AND firm_access.feature_enabled(e.firm,'membershipManagement')
    FROM firm_access.organization_entry_with_members(digest,included) e
$$;
REVOKE ALL ON FUNCTION firm_access.organization_features(bytea,text[]) FROM PUBLIC;

-- Preserve the 010 signatures, privileges, locks, denials and replay rules.
-- Only the rollout predicate changes in these two function bodies.
CREATE OR REPLACE FUNCTION firm_access.member_directory(digest bytea, expected uuid, included text[])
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

CREATE OR REPLACE FUNCTION firm_access.change_membership(digest bytea, expected uuid, target uuid, version uuid,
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

RESET ROLE;
