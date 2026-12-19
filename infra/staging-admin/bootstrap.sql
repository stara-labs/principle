-- One-time staging database owner action after migration 004. No passwords.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'principle_staging' OR
     to_regprocedure('firm_access.operator_binding(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'staging onboarding schema required';
  END IF;
END $$;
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
COMMIT;
