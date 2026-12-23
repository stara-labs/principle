BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.staff_delivery(attempt uuid, correlation uuid)
 RETURNS TABLE(firm uuid, reference uuid, tenant text, email text)
 LANGUAGE sql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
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
REVOKE ALL ON FUNCTION firm_access.staff_delivery(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) TO principle_staff_issuer;

CREATE FUNCTION firm_access.finish_staff_send(attempt uuid, result text, confirmation uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  action firm_access.staff_actions%ROWTYPE;
BEGIN
  IF result IS NULL OR result NOT IN ('unknown','sent','failed') THEN RETURN NULL; END IF;
  IF confirmation IS NOT NULL THEN
    IF result <> 'sent' THEN RETURN NULL; END IF;
    UPDATE firm_access.staff_actions i SET delivery = 'sent'
      WHERE i.attempt_id = attempt AND i.id = confirmation
        AND i.delivery = 'unknown' AND i.observed_at IS NOT NULL
      RETURNING * INTO action;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM protected_audit.record_staff_issue(action.organization_id, action.actor_id,
      action.id, action.operation, 'confirmed_sent');
    RETURN 'sent';
  END IF;
  UPDATE firm_access.staff_actions i SET delivery = result, observed_at = clock_timestamp()
    WHERE i.attempt_id = attempt AND i.observed_at IS NULL
      AND (i.sender_ack_at IS NULL OR result <> 'failed')
    RETURNING * INTO action;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM protected_audit.record_staff_issue(action.organization_id, action.actor_id, action.id, action.operation, result);
  RETURN result;
EXCEPTION WHEN OTHERS THEN
  IF action.id IS NULL THEN RAISE; END IF;
  PERFORM protected_audit.staff_failure(action.organization_id, action.actor_id,
    action.operation, action.id, 'observation');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid) TO principle_staff_observer;

CREATE FUNCTION firm_access.accept_staff_handoff(correlation uuid, offer uuid, recipient text)
 RETURNS boolean
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  UPDATE firm_access.staff_actions d SET sender_ack_at = clock_timestamp()
    FROM firm_access.staff_invitations i
    WHERE d.id = correlation AND d.invitation_id = offer AND i.id = offer
      AND i.organization_id = d.organization_id AND i.work_email = recipient COLLATE "C"
      AND d.attempt_id IS NOT NULL AND d.delivery = 'unknown' AND d.sender_ack_at IS NULL;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text) TO principle_staff_sender;

CREATE FUNCTION firm_access.reconcile_staff_send(firm uuid, request_key uuid)
 RETURNS TABLE(reference uuid, expires_at timestamp with time zone, delivery text)
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  action firm_access.staff_actions%ROWTYPE;
BEGIN
  SELECT d.* INTO action FROM firm_access.staff_actions d
    WHERE d.organization_id = firm AND d.request_id = request_key AND d.attempt_id IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF action.delivery = 'unknown' AND action.sender_ack_at IS NOT NULL THEN
    IF action.observed_at IS NULL THEN
      PERFORM firm_access.finish_staff_send(action.attempt_id, 'unknown');
    END IF;
    PERFORM firm_access.finish_staff_send(action.attempt_id, 'sent', action.id);
  END IF;
  RETURN QUERY SELECT i.id, i.expires_at, d.delivery
    FROM firm_access.staff_actions d JOIN firm_access.staff_invitations i
      ON i.id = d.invitation_id AND i.organization_id = d.organization_id
    WHERE d.id = action.id;
END
$$;
REVOKE ALL ON FUNCTION firm_access.reconcile_staff_send(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.reconcile_staff_send(uuid,uuid) TO principle_staff_observer;

COMMIT;
