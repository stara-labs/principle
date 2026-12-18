-- Pending after request-guard.sql. Access owner only, no runtime registration.
BEGIN;
CREATE TABLE firm_access.staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  issuer_id uuid NOT NULL,
  work_email text COLLATE "C" NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role = 'member'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  retired_at timestamptz,
  FOREIGN KEY (organization_id, issuer_id) REFERENCES firm_access.memberships (organization_id, id),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX pending_staff_address ON firm_access.staff_invitations (organization_id, work_email)
  WHERE retired_at IS NULL;

-- Each explicit action has its own replay key, immutable audit correlation
-- and (only for sends) private observation handle. No delivery updates an offer.
CREATE TABLE firm_access.staff_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('issue','resend','cancel','correct')),
  target_id uuid,
  invitation_id uuid NOT NULL,
  attempt_id uuid UNIQUE,
  delivery text CHECK (delivery IN ('unknown','sent','failed')),
  observed_at timestamptz,
  sender_ack_at timestamptz,
  UNIQUE (organization_id, request_id),
  FOREIGN KEY (organization_id, actor_id) REFERENCES firm_access.memberships (organization_id, id),
  FOREIGN KEY (organization_id, target_id) REFERENCES firm_access.staff_invitations (organization_id, id),
  FOREIGN KEY (organization_id, invitation_id) REFERENCES firm_access.staff_invitations (organization_id, id),
  CHECK ((operation = 'issue') = (target_id IS NULL)),
  CHECK ((operation = 'cancel') = (attempt_id IS NULL)),
  CHECK ((operation = 'cancel') = (delivery IS NULL))
);
CREATE UNIQUE INDEX one_unresolved_send ON firm_access.staff_actions (invitation_id) WHERE delivery = 'unknown';

CREATE FUNCTION firm_access.staff_action(digest bytea, firm uuid, request_id_arg uuid,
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
        OR EXISTS (SELECT FROM firm_access.identities p WHERE p.organization_id = scope_id AND p.verified_email = recipient)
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
REVOKE ALL ON FUNCTION firm_access.staff_action(bytea,uuid,uuid,text,uuid,text) FROM PUBLIC;

-- The trusted observer can append one first observation. Only a positive
-- confirmation matching both original identifiers can resolve an observed unknown.
CREATE FUNCTION firm_access.finish_staff_send(attempt uuid, result text, confirmation uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
-- This is the synthetic sender's durable acceptance boundary. Only that
-- independent principal may acknowledge. Never take a caller's status value.
CREATE FUNCTION firm_access.accept_staff_handoff(correlation uuid, offer uuid, recipient text)
RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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

-- Observer only. The original compound request key survives process loss.
-- Reuse the initial and late-observation writers. Neither can cause a send.
CREATE FUNCTION firm_access.reconcile_staff_send(firm uuid, request_key uuid)
RETURNS TABLE (reference uuid, expires_at timestamptz, delivery text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
COMMIT;
