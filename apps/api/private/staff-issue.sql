-- Pending after request-guard.sql. Access owner only, no runtime registration.
BEGIN;
CREATE TABLE firm_access.staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  issuer_id uuid NOT NULL,
  request_id uuid NOT NULL,
  work_email text COLLATE "C" NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role = 'member'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  retired_at timestamptz,
  delivery text NOT NULL DEFAULT 'unknown' CHECK (delivery IN ('unknown','sent','failed')),
  observed_at timestamptz,
  attempt_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  FOREIGN KEY (organization_id, issuer_id) REFERENCES firm_access.memberships (organization_id, id),
  UNIQUE (organization_id, request_id)
);
CREATE UNIQUE INDEX pending_staff_address ON firm_access.staff_invitations (organization_id, work_email)
  WHERE retired_at IS NULL;

CREATE FUNCTION firm_access.issue_staff(digest bytea, firm uuid, request_id_arg uuid, recipient text)
RETURNS TABLE (reference uuid, expires_at timestamptz, delivery text, dispatch uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid;
  candidate uuid;
  scope_id uuid;
  minutes integer;
  offer firm_access.staff_invitations%ROWTYPE;
  issued timestamptz;
BEGIN
  -- Serialize issuance and policy changes per firm. Use the handle only to
  -- discover the lock target. The actual authority check follows the wait.
  SELECT o.invitation_minutes, s.membership_id INTO minutes, candidate FROM firm_access.organizations o
    JOIN firm_access.sessions s ON s.organization_id = o.id
    WHERE o.id = firm AND s.token_hash = digest AND s.revoked_at IS NULL
    FOR NO KEY UPDATE OF o;
  IF minutes IS NOT NULL THEN
    -- A delivery observation can still hold the expired offer. Wait before
    -- sampling session validity or the new offer's issuance time.
    PERFORM FROM firm_access.staff_invitations i WHERE i.organization_id = firm
      AND i.work_email = recipient COLLATE "C" AND i.retired_at IS NULL FOR UPDATE;
    SELECT a.organization_id, a.membership_id INTO scope_id, actor
      FROM firm_access.staff_invitation_actor(digest, firm) a;
  END IF;
  IF actor IS NULL THEN
    -- Independently verify attribution. A profile check never permits issuance.
    SELECT a.organization_id, a.membership_id INTO scope_id, actor
      FROM firm_access.checked_session(digest, 'read-own-profile', candidate, false) a
      WHERE a.organization_id = firm;
    PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, 'denied', 'authority');
    RETURN;
  END IF;

  SELECT i.* INTO offer FROM firm_access.staff_invitations i
    WHERE i.organization_id = scope_id AND i.request_id = request_id_arg;
  IF FOUND THEN
    IF offer.issuer_id <> actor OR offer.work_email IS DISTINCT FROM recipient COLLATE "C" THEN
      PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, 'denied', 'conflict');
      RETURN;
    END IF;
    PERFORM protected_audit.record_staff_issue(scope_id, actor, offer.id, 'replayed');
    RETURN QUERY SELECT offer.id, offer.expires_at, offer.delivery, NULL::uuid;
    RETURN;
  END IF;

  issued := clock_timestamp();
  IF request_id_arg IS NULL OR recipient IS NULL OR length(recipient) > 254
    OR length(split_part(recipient, '@', 1)) > 64
    OR recipient COLLATE "C" !~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
    OR EXISTS (SELECT FROM firm_access.identities p WHERE p.organization_id = scope_id AND p.verified_email = recipient)
    OR EXISTS (SELECT FROM firm_access.staff_invitations i WHERE i.organization_id = scope_id
      AND i.work_email = recipient AND i.retired_at IS NULL AND i.expires_at > issued) THEN
    PERFORM protected_audit.record_staff_issue(scope_id, actor, NULL, 'denied', 'recipient_or_request');
    RETURN;
  END IF;
  UPDATE firm_access.staff_invitations i SET retired_at = issued
    WHERE i.organization_id = scope_id AND i.work_email = recipient AND i.retired_at IS NULL AND i.expires_at <= issued;
  INSERT INTO firm_access.staff_invitations (organization_id, issuer_id, request_id, work_email, issued_at, expires_at)
    VALUES (scope_id, actor, request_id_arg, recipient, issued, issued + make_interval(mins => minutes))
    RETURNING * INTO STRICT offer;
  PERFORM protected_audit.record_staff_issue(scope_id, actor, offer.id, 'created');
  RETURN QUERY SELECT offer.id, offer.expires_at, offer.delivery, offer.attempt_id;
END
$$;
REVOKE ALL ON FUNCTION firm_access.issue_staff(bytea,uuid,uuid,text) FROM PUBLIC;

-- Separate trusted sender pool. One observation per original dispatch.
CREATE FUNCTION firm_access.finish_staff_send(attempt uuid, result text)
RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  offer firm_access.staff_invitations%ROWTYPE;
BEGIN
  IF result NOT IN ('unknown','sent','failed') THEN RETURN NULL; END IF;
  UPDATE firm_access.staff_invitations i SET delivery = result, observed_at = clock_timestamp()
    WHERE i.attempt_id = attempt AND i.observed_at IS NULL
    RETURNING * INTO offer;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM protected_audit.record_staff_issue(offer.organization_id, offer.issuer_id, offer.id, result);
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION firm_access.finish_staff_send(uuid,text) FROM PUBLIC;
COMMIT;
