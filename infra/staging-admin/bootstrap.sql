-- One-time staging owner transaction after Prisma deployment. No passwords or operator login.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir ../staging-app/verify-onboarding-owner.sql

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles r WHERE rolname IN ('principle_access_owner', 'principle_audit_owner')
      AND (pg_has_role('principle_staging_migrator', r.oid, 'MEMBER')
        OR pg_has_role(current_user, r.oid, 'SET, USAGE')
        OR has_database_privilege(r.oid, current_database(), 'CREATE'))
  ) THEN
    RAISE EXCEPTION 'Retire migration privileges before operator setup';
  END IF;
END $$;

-- Resolve protected routines as their owner. The database owner never
-- receives direct USAGE on firm_access. Temporary rights end before commit.
GRANT principle_access_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON DATABASE principle_staging TO principle_access_owner;
SET LOCAL ROLE principle_access_owner;
DO $$
BEGIN
  IF to_regprocedure('firm_access.operator_binding(uuid,text)') IS NULL
     OR to_regprocedure('firm_access.pending_staff(bytea,text,text,uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Expected Prisma onboarding routines';
  END IF;
END $$;
RESET ROLE;
SET LOCAL createrole_self_grant = '';
CREATE ROLE principle_staging_operator_primary NOLOGIN;
CREATE ROLE principle_staging_operator_backup NOLOGIN;
CREATE ROLE principle_staging_operator_observer NOLOGIN;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_operator_primary,
  principle_staging_operator_backup, principle_staging_operator_observer;
SET LOCAL ROLE principle_access_owner;
GRANT USAGE ON SCHEMA firm_access TO principle_staging_operator_primary,
  principle_staging_operator_backup, principle_staging_operator_observer;
GRANT EXECUTE ON FUNCTION firm_access.operator_binding(uuid,text), firm_access.operator_queue(bytea),
  firm_access.panel_issue(bytea,uuid,uuid,text,text)
  TO principle_staging_operator_primary, principle_staging_operator_backup;
GRANT EXECUTE ON FUNCTION firm_access.observe_initial(uuid,text) TO principle_staging_operator_observer;

CREATE SCHEMA operator_test;
REVOKE ALL ON SCHEMA operator_test FROM PUBLIC;
CREATE TABLE operator_test.receipts (
  attempt uuid PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION operator_test.receive(key uuid, firm uuid, invitation uuid, address text)
RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE deadline timestamptz;
BEGIN
  IF current_database() <> 'principle_staging' OR address !~ '^[^@[:space:]]+@example[.]test$' THEN
    RETURN false;
  END IF;
  SELECT i.expires_at INTO deadline FROM firm_access.initial_handoffs h
    JOIN firm_access.invitations i ON i.id=h.invitation_id
    JOIN firm_access.organizations f ON f.id=i.organization_id
    JOIN firm_access.approvals a ON a.id=i.approval_id AND a.partner_id=f.partner_id
    WHERE NOT a.retired AND a.work_email=i.work_email COLLATE "C"
      AND a.administrator_name=i.administrator_name COLLATE "C"
      AND h.attempt=key AND h.delivery='unknown' AND i.id=invitation AND f.id=firm
      AND i.work_email=address COLLATE "C" AND f.active AND i.expires_at>clock_timestamp()
      AND i.cancelled_at IS NULL AND i.consumed_at IS NULL FOR SHARE OF a,f,i,h;
  IF NOT FOUND OR deadline <= clock_timestamp() THEN RETURN false; END IF;
  INSERT INTO operator_test.receipts(attempt) VALUES (key) ON CONFLICT DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION operator_test.receive(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT USAGE ON SCHEMA operator_test TO principle_staging_operator_observer;
GRANT EXECUTE ON FUNCTION operator_test.receive(uuid,uuid,uuid,text) TO principle_staging_operator_observer;
RESET ROLE;
REVOKE SET OPTION FOR principle_access_owner FROM CURRENT_USER;
REVOKE CREATE ON DATABASE principle_staging FROM principle_access_owner;
DO $$
BEGIN
  IF pg_has_role(current_user, 'principle_access_owner', 'SET, USAGE')
     OR has_database_privilege('principle_access_owner', current_database(), 'CREATE')
     OR has_schema_privilege(current_user, 'firm_access', 'USAGE') THEN
    RAISE EXCEPTION 'Temporary bootstrap rights remain';
  END IF;
END $$;
COMMIT;
