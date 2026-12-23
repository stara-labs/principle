BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_audit_owner;

CREATE FUNCTION protected_audit.staff_failure(firm uuid, actor uuid, op text, action_key uuid, phase text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF phase = 'observation' THEN
    INSERT INTO protected_audit.staff_failures
      (organization_id, actor_id, verified_email, actor_role, operation, stage, action_id)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, phase, action_id
      FROM protected_audit.staff_issuance WHERE action_id = action_key AND organization_id = firm
        AND actor_id = actor AND operation = op AND outcome IN ('created','corrected','resend_requested');
  ELSIF phase = 'denial' AND actor IS NULL AND firm IS NULL THEN
    INSERT INTO protected_audit.staff_failures (operation, stage) VALUES (op, phase);
  ELSE
    INSERT INTO protected_audit.staff_failures
      (organization_id, actor_id, verified_email, actor_role, operation, stage)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, phase
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      WHERE m.organization_id = firm AND m.id = actor AND m.active;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff failure evidence unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.staff_failure(uuid,uuid,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.staff_failure(uuid,uuid,text,uuid,text) TO principle_access_owner;

CREATE FUNCTION protected_audit.record_staff_issue(
  firm uuid,
  actor uuid,
  action_key uuid,
  op text,
  result text,
  category text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF actor IS NULL AND firm IS NULL AND action_key IS NULL AND result = 'denied' THEN
    INSERT INTO protected_audit.staff_issuance (operation, outcome, reason) VALUES (op, 'denied', category);
    RETURN;
  END IF;
  -- Bind observations to the initiating action, even after cancellation or a role change.
  IF result = 'expired' THEN
    -- The action ID identifies the original issuance. The snapshot belongs
    -- to the current administrator who encountered the expired invitation.
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, invitation_id, outcome)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, d.id, d.invitation_id, result
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      JOIN firm_access.staff_actions d ON d.organization_id = m.organization_id
        AND d.id = action_key AND d.operation IN ('issue','correct')
      WHERE m.organization_id = firm AND m.id = actor AND m.active AND m.role = 'administrator'
      ON CONFLICT (invitation_id) WHERE outcome = 'expired' DO NOTHING;
    IF NOT FOUND AND NOT EXISTS (SELECT FROM protected_audit.staff_issuance
      WHERE organization_id = firm AND action_id = action_key AND outcome = 'expired') THEN
      RAISE EXCEPTION 'staff expiry evidence unavailable';
    END IF;
    RETURN;
  ELSIF result = 'confirmed_sent' THEN
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id,
       invitation_id, outcome, unknown_receipt_id)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id,
      invitation_id, result, receipt_id FROM protected_audit.staff_issuance WHERE action_id = action_key
      AND organization_id = firm AND actor_id = actor AND operation = op AND outcome = 'unknown';
  ELSIF result IN ('sent','failed','unknown') THEN
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, outcome)
    SELECT organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, result
      FROM protected_audit.staff_issuance WHERE action_id = action_key AND organization_id = firm
        AND actor_id = actor AND operation = op AND outcome IN ('created','corrected','resend_requested');
  ELSE
    INSERT INTO protected_audit.staff_issuance
      (organization_id, actor_id, verified_email, actor_role, operation, action_id, target_id, invitation_id, outcome, reason)
    SELECT m.organization_id, m.id, p.verified_email, m.role, op, d.id, d.target_id, d.invitation_id, result, category
      FROM firm_access.memberships m JOIN firm_access.identities p
        ON p.id = m.identity_id AND p.organization_id = m.organization_id
      LEFT JOIN firm_access.staff_actions d ON d.id = action_key AND d.organization_id = firm
        AND d.actor_id = actor AND d.operation = op
      WHERE m.organization_id = firm AND m.id = actor AND m.active
        AND (m.role = 'administrator' OR (result = 'denied' AND m.role = 'member'))
        AND d.id IS NOT DISTINCT FROM action_key;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff issuance evidence unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) TO principle_access_owner;

CREATE FUNCTION protected_audit.record_staff_acceptance(member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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

CREATE FUNCTION protected_audit.record_membership(
  actor uuid,
  target uuid,
  op text,
  verdict text,
  cause text,
  change_id uuid DEFAULT NULL::uuid,
  prior text DEFAULT NULL::text,
  fresh boolean DEFAULT NULL::boolean,
  revoked integer DEFAULT 0,
  cancelled uuid[] DEFAULT '{}'::uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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
REVOKE ALL ON FUNCTION protected_audit.record_membership(uuid,uuid,text,text,text,uuid,text,boolean,integer,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_membership(uuid,uuid,text,text,text,uuid,text,boolean,integer,uuid[]) TO principle_access_owner;

CREATE FUNCTION protected_audit.observe_membership_notice(reference uuid, verdict text)
 RETURNS boolean
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  INSERT INTO protected_audit.membership_notices(receipt_id,outcome)
    SELECT receipt_id,verdict FROM protected_audit.membership_effects
      WHERE action_id=reference AND notification_required
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION protected_audit.observe_membership_notice(uuid,text) FROM PUBLIC;

CREATE FUNCTION protected_audit.record_feature(
  firm uuid,
  actor uuid,
  name text,
  prior boolean,
  resulting boolean,
  purpose text,
  verdict text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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

COMMIT;
