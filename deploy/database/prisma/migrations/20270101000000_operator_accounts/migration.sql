BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE principle_audit_owner;
CREATE TABLE protected_audit.operator_account_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor uuid, target uuid, action text NOT NULL, reason text NOT NULL, outcome text NOT NULL
);
CREATE FUNCTION protected_audit.account_event(uuid,uuid,text,text,text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
  INSERT INTO protected_audit.operator_account_events(actor,target,action,reason,outcome)
    VALUES ($1,$2,$3,$4,$5)
$$;
REVOKE ALL ON FUNCTION protected_audit.account_event(uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.account_event(uuid,uuid,text,text,text) TO principle_access_owner;
RESET ROLE;
SET LOCAL ROLE principle_access_owner;

-- Only the custodian can pre-register an existing provider UID or confer management.
-- A new invitation gets neither a panel login nor manager rights.
CREATE TABLE firm_access.operator_accounts (
  actor uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name text NOT NULL,
  subject text UNIQUE,
  uid text UNIQUE,
  manager boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('reserved','pending','claiming','enrolling','active','suspended','canceled','withdrawn')),
  challenge bytea UNIQUE, deadline timestamptz,
  attempt uuid, delivery text,
  last_login timestamptz, withdrawn timestamptz, last_reset timestamptz,
  session_key bytea UNIQUE, session_end timestamptz,
  CHECK (state NOT IN ('active','enrolling','suspended') OR (subject IS NOT NULL AND uid IS NOT NULL)),
  CHECK ((challenge IS NOT NULL) = (state = 'pending')),
  CHECK (state <> 'pending' OR (deadline IS NOT NULL AND octet_length(challenge)=32))
);

-- Reserve before sending. An unknown send stays unknown until an explicit replacement.
CREATE FUNCTION firm_access.valid_account_service()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
  SELECT current_database()='principle_staging' AND session_user='principle_staging_accounts'
    AND firm_access.restricted_operator_login(session_user::regrole)
    AND NOT EXISTS (
      SELECT FROM pg_namespace n WHERE n.nspname IN ('protected_audit','operator_test','public')
        AND has_schema_privilege(session_user,n.oid,'USAGE'))
    AND NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.pronamespace='firm_access'::regnamespace
        AND p.proname NOT IN ('valid_account_service','account_command')
        AND has_function_privilege(session_user,p.oid,'EXECUTE'))
$$;
REVOKE ALL ON FUNCTION firm_access.valid_account_service() FROM PUBLIC;

CREATE FUNCTION firm_access.account_command(
  op text, google_subject text, address text, cookie bytea, recipient text,
  display_label text, secret_hash bytea, request_id uuid, reason text, expected uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
DECLARE
  caller firm_access.operator_accounts;
  person firm_access.operator_accounts;
  manager_session boolean := false;
  login firm_access.operator_sessions;
  expires timestamptz;
  result jsonb;
  sampled timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR firm_access.valid_account_service() IS NOT TRUE
    OR google_subject IS NULL OR address IS NULL
    OR op IS NULL OR op NOT IN ('list','invite','resend','cancel','claim','activated','setup_unknown','review_renewal','renew','withdraw','accepted','failed','unknown',
      'reset','forgot','reset_sent','reset_unknown','revoke','suspend','restore')
    OR reason IS NULL OR reason NOT IN ('onboarding','support','security','reviewed','system')
    THEN RETURN NULL; END IF;

  -- This low-volume directory serializes competing management actions, including
  -- mutual suspension. Session issuance locks only the affected account row.
  PERFORM pg_advisory_xact_lock(102,26);
  SELECT * INTO caller FROM firm_access.operator_accounts a
    WHERE a.subject=google_subject AND a.email=address FOR UPDATE;
  SELECT * INTO person FROM firm_access.operator_accounts a WHERE a.email=recipient FOR UPDATE;
  IF caller.state='active' AND caller.manager THEN
    SELECT s.* INTO login FROM firm_access.operator_sessions s JOIN firm_access.operators o USING(actor_id)
      WHERE s.actor_id=caller.actor AND o.verified_email=address AND s.digest=cookie
      FOR SHARE OF s,o;
  END IF;
  -- A lock wait may outlast the manager's proof.
  sampled := clock_timestamp();
  expires := least(login.expires_at, login.mfa_at + interval '5 minutes');
  manager_session := login.digest IS NOT NULL AND login.revoked_at IS NULL
    AND sampled>=login.mfa_at AND sampled<expires;

  IF op='list' AND caller.state='active' AND caller.session_key=cookie AND caller.session_end>sampled THEN
    expires := caller.session_end;
    result := '{"manager":false,"accounts":[]}'::jsonb;
  ELSIF op='list' AND manager_session THEN
    SELECT jsonb_build_object('manager',true,'accounts',jsonb_agg(jsonb_build_object(
      'version',coalesce(a.attempt,a.actor),'name',a.display_name,'email',a.email,'manager',a.manager,'self',a.actor=caller.actor,
      'state',a.state,'expiry',a.deadline,'delivery',a.delivery,'lastLogin',a.last_login
    ) ORDER BY a.email)) INTO result FROM firm_access.operator_accounts a;
  ELSIF op='claim' AND person.state='pending' AND person.email=address
    AND person.deadline>sampled AND person.challenge=secret_hash AND request_id IS NOT NULL
    AND (person.subject IS NULL OR person.subject=google_subject)
    AND NOT EXISTS (SELECT FROM firm_access.operator_accounts WHERE subject=google_subject AND actor<>person.actor) THEN
    UPDATE firm_access.operator_accounts SET subject=google_subject,state='claiming',challenge=NULL,
      attempt=request_id,deadline=sampled+interval '15 minutes' WHERE actor=person.actor;
    result := jsonb_build_object('uid',person.uid,'actor',person.actor);
  ELSIF op='setup_unknown' AND person.state='claiming' AND person.attempt=request_id THEN
    result := '{}'::jsonb;
  ELSIF op='activated' AND person.state='claiming' AND person.subject=google_subject AND person.email=address
    AND person.attempt=request_id AND person.deadline>sampled AND display_label IS NOT NULL
    AND (person.uid IS NULL OR person.uid=display_label) THEN
    UPDATE firm_access.operator_accounts SET uid=display_label,state='enrolling' WHERE actor=person.actor;
    result := '{}'::jsonb;
  ELSIF op IN ('accepted','failed','unknown') AND person.attempt=request_id
    AND person.state='pending' AND person.delivery='unknown' THEN
    UPDATE firm_access.operator_accounts SET delivery=op WHERE actor=person.actor;
    result := '{}'::jsonb;
  ELSIF op IN ('reset_sent','reset_unknown') AND person.attempt=request_id THEN
    result := '{}'::jsonb;
  ELSIF op IN ('reset','forgot') AND person.state='active'
    AND ((op='forgot' AND person.actor=caller.actor) OR (op='reset' AND manager_session AND coalesce(person.attempt,person.actor) IS NOT DISTINCT FROM expected))
    AND (person.last_reset IS NULL OR person.last_reset<sampled-interval '5 minutes') THEN
    UPDATE firm_access.operator_accounts SET last_reset=sampled,attempt=request_id WHERE actor=person.actor;
    result := jsonb_build_object('uid',person.uid);
  ELSIF manager_session AND person.actor IS DISTINCT FROM caller.actor
    AND coalesce(person.attempt,person.actor) IS NOT DISTINCT FROM expected THEN
    IF ((op='invite' AND (person.actor IS NULL OR person.state IN ('reserved','canceled')))
        OR (op='resend' AND person.state='pending'))
      AND octet_length(secret_hash)=32 AND request_id IS NOT NULL THEN
      IF person.actor IS NULL THEN
        INSERT INTO firm_access.operator_accounts(email,display_name,state)
          VALUES(recipient,display_label,'reserved') RETURNING * INTO person;
      END IF;
      UPDATE firm_access.operator_accounts SET state='pending',challenge=secret_hash,
        attempt=request_id,delivery='unknown',deadline=sampled+interval '24 hours' WHERE actor=person.actor;
      result := '{}'::jsonb;
    ELSIF op='withdraw' AND person.state IN ('claiming','enrolling') THEN
      UPDATE firm_access.operator_accounts SET state='withdrawn',attempt=request_id,deadline=NULL,
        withdrawn=sampled WHERE actor=person.actor;
      result := '{}'::jsonb;
    ELSIF op IN ('review_renewal','renew') AND person.state='enrolling'
        AND person.deadline<=sampled AND reason='reviewed' THEN
      -- Authorize lookup before contacting Google. The second call rechecks the
      -- manager, version and exact tenant UID after the provider round trip.
      IF op='review_renewal' THEN
        result := jsonb_build_object('uid',person.uid);
      ELSIF person.uid=display_label THEN
        UPDATE firm_access.operator_accounts SET deadline=sampled+interval '15 minutes',attempt=request_id
          WHERE actor=person.actor;
        result := '{}'::jsonb;
      END IF;
    ELSIF op='cancel' AND person.state='pending' THEN
      UPDATE firm_access.operator_accounts SET state='canceled',attempt=request_id,challenge=NULL,deadline=NULL WHERE actor=person.actor;
      result := '{}'::jsonb;
    ELSIF op IN ('suspend','revoke') AND person.state='active' THEN
      IF op='suspend' THEN
        UPDATE firm_access.operator_accounts SET state='suspended' WHERE actor=person.actor;
      END IF;
      result := '{}'::jsonb;
    ELSIF op='restore' AND person.state='suspended' AND reason='reviewed' THEN
      UPDATE firm_access.operator_accounts SET state='active' WHERE actor=person.actor;
      result := '{}'::jsonb;
    END IF;
  END IF;
  IF result IS NOT NULL AND op IN ('reset','forgot','revoke','suspend','restore') THEN
    UPDATE firm_access.operator_accounts SET attempt=request_id,withdrawn=clock_timestamp(),session_key=NULL,session_end=NULL
      WHERE actor=person.actor;
    UPDATE firm_access.operator_sessions SET revoked_at=clock_timestamp()
      WHERE actor_id=person.actor AND revoked_at IS NULL;
  END IF;
  IF op='list' AND result IS NOT NULL THEN
    result := result || jsonb_build_object('remaining',floor(extract(epoch FROM expires-sampled)*1000));
  END IF;
  PERFORM protected_audit.account_event(caller.actor,person.actor,op,reason,
    CASE WHEN result IS NULL THEN 'denied' ELSE 'recorded' END);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION firm_access.account_command(text,text,text,bytea,text,text,bytea,uuid,text,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION firm_access.valid_operator_issuer()
RETURNS boolean LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT current_database() = 'principle_staging'
    AND session_user = 'principle_staging_operator_issuer'
    AND firm_access.restricted_operator_login(session_user::regrole)
    AND NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.pronamespace = 'firm_access'::regnamespace
        AND p.oid NOT IN (to_regprocedure('firm_access.valid_operator_issuer()'),
          to_regprocedure('firm_access.directory_binding(text,text)'),
          to_regprocedure('firm_access.change_operator_session(text,uuid,text,text,bytea,bigint,bigint)'))
        AND has_function_privilege(session_user, p.oid, 'EXECUTE'))
    AND NOT EXISTS (
      SELECT FROM pg_namespace n
      WHERE n.nspname IN ('protected_audit','operator_test','public')
        AND has_schema_privilege(session_user, n.oid, 'USAGE'))
$$;

CREATE FUNCTION firm_access.directory_binding(google_subject text, address text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('actor',a.actor,'email',a.email,'uid',a.uid,'subject',a.subject,
    'user',coalesce(o.login_name::text,'directory'),
    'setupExpiresAt',floor(extract(epoch FROM a.deadline)))
  FROM firm_access.operator_accounts a
  LEFT JOIN firm_access.operators o ON o.actor_id=a.actor AND o.verified_email=a.email
  WHERE a.subject=google_subject AND a.email=address AND a.state IN ('active','enrolling')
    AND (firm_access.valid_operator_issuer() OR
      (a.state='active' AND o.login_name=session_user AND o.login_oid=session_user::regrole
        AND firm_access.restricted_operator_login(o.login_oid)))
$$;
REVOKE ALL ON FUNCTION firm_access.directory_binding(text,text) FROM PUBLIC;

-- Wrap the reviewed firm-specific checks without replacing or weakening them.
CREATE FUNCTION firm_access.named_operator_session(
  operation text, actor uuid, login text, email text, key bytea,
  authenticated bigint DEFAULT NULL, deadline bigint DEFAULT NULL
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  changed boolean := false;
  sampled numeric;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR firm_access.valid_operator_issuer() IS NOT TRUE
    OR operation IS NULL OR operation NOT IN ('issue','revoke')
    OR octet_length(key) IS DISTINCT FROM 32 THEN
    RETURN false;
  END IF;
  PERFORM FROM firm_access.operators WHERE actor_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM FROM firm_access.operator_sessions WHERE actor_id = actor AND revoked_at IS NULL FOR UPDATE;

  -- A lock wait can outlive a login, a grant or the entire five-minute proof.
  IF NOT EXISTS (
    SELECT FROM firm_access.operators o JOIN pg_roles r
      ON r.oid = o.login_oid AND r.rolname = o.login_name
    WHERE o.actor_id = actor AND o.verified_email = email COLLATE "C"
      AND r.rolname::text = login COLLATE "C"
      AND r.rolname IN ('principle_staging_operator_primary','principle_staging_operator_backup')
      AND firm_access.restricted_operator_login(r.oid)
      AND has_schema_privilege(r.oid, 'firm_access', 'USAGE')
      AND NOT has_function_privilege(r.oid, 'firm_access.provision(uuid)', 'EXECUTE')
      AND NOT has_function_privilege(r.oid, 'firm_access.observe_initial(uuid,text)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.operator_binding(uuid,text)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.operator_queue(bytea)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.panel_issue(bytea,uuid,uuid,text,text)', 'EXECUTE')
  ) OR firm_access.valid_operator_issuer() IS NOT TRUE THEN
    RETURN false;
  END IF;

  IF operation = 'revoke' THEN
    UPDATE firm_access.operator_sessions SET revoked_at = clock_timestamp()
      WHERE actor_id = actor AND digest = key AND revoked_at IS NULL;
    changed := FOUND;
  ELSE
    sampled := extract(epoch FROM clock_timestamp());
    IF authenticated <= sampled AND deadline > sampled AND deadline <= authenticated::numeric + 300
      -- A proof from before sign-out may arrive late, even if it was
      -- never used. Require a later second than either event.
      AND NOT EXISTS (SELECT FROM firm_access.operator_sessions
        WHERE actor_id = actor AND greatest(mfa_at, revoked_at) >= to_timestamp(authenticated)) THEN
      INSERT INTO firm_access.operator_sessions(digest, actor_id, mfa_at, expires_at)
        VALUES (key, actor, to_timestamp(authenticated), to_timestamp(deadline))
        ON CONFLICT DO NOTHING;
      changed := FOUND;
      IF changed THEN
        UPDATE firm_access.operator_sessions SET revoked_at = clock_timestamp()
          WHERE actor_id = actor AND digest <> key AND revoked_at IS NULL;
      END IF;
    END IF;
  END IF;

  PERFORM protected_audit.record_operator_session(actor, operation, changed);
  RETURN changed;
END $$;
REVOKE ALL ON FUNCTION firm_access.named_operator_session(text,uuid,text,text,bytea,bigint,bigint) FROM PUBLIC;
CREATE OR REPLACE FUNCTION firm_access.change_operator_session(
  operation text, actor uuid, login text, email text, key bytea,
  authenticated bigint DEFAULT NULL, deadline bigint DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
DECLARE
  entry firm_access.operator_accounts;
  changed boolean;
  sampled numeric;
BEGIN
  IF NOT firm_access.valid_operator_issuer() OR octet_length(key) IS DISTINCT FROM 32
    OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
  SELECT a.* INTO entry FROM firm_access.operator_accounts a WHERE a.actor=$2 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN firm_access.named_operator_session(operation,actor,login,email,key,authenticated,deadline);
  END IF;
  -- An initial session must still correspond to the exact setup window
  -- checked against the provider's enrolledAt field before this lock.
  IF entry.state='enrolling' THEN
    IF operation IS DISTINCT FROM 'enrolled:' || floor(extract(epoch FROM entry.deadline))::text THEN
      RETURN false;
    END IF;
    operation := 'issue';
  END IF;
  IF entry.email IS DISTINCT FROM email OR entry.state NOT IN ('enrolling','active') THEN RETURN false; END IF;
  sampled := extract(epoch FROM clock_timestamp());
  IF operation='issue' AND (authenticated IS NULL OR deadline IS NULL
      OR authenticated>sampled OR deadline<=sampled OR deadline>authenticated::numeric+300
      OR greatest(entry.last_login,entry.withdrawn)>=to_timestamp(authenticated)) THEN RETURN false; END IF;
  IF login='directory' AND NOT EXISTS (SELECT FROM firm_access.operators WHERE actor_id=$2) THEN
    IF operation='issue' THEN
      UPDATE firm_access.operator_accounts a SET session_key=key,session_end=to_timestamp($7)
        WHERE a.actor=$2;
      changed := true;
    ELSIF operation='revoke' THEN
      UPDATE firm_access.operator_accounts a SET session_key=NULL,session_end=NULL,withdrawn=clock_timestamp()
        WHERE a.actor=$2 AND session_key=key;
      changed := FOUND;
    ELSE RETURN false;
    END IF;
    PERFORM protected_audit.record_operator_session(actor,operation,changed);
  ELSE
    changed := firm_access.named_operator_session(operation,actor,login,email,key,authenticated,deadline);
  END IF;
  IF changed AND operation='issue' THEN
    UPDATE firm_access.operator_accounts a SET state='active',last_login=to_timestamp(authenticated),
      deadline=NULL WHERE a.actor=$2;
  END IF;
  RETURN changed;
END $$;
RESET ROLE;
COMMIT;
