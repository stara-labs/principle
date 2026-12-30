-- Shared by the protected listener and migration job. An unconfigured cluster
-- has no customer logins. Once provisioned the complete set must stay intact.
DO $customer$
DECLARE
  valid boolean;
BEGIN
  WITH permitted(login, namespace, routines) AS (VALUES
    ('principle_staging_customer_verifier', 'firm_access',
      ARRAY['accept_staff','activate','customer_binding','initial_context','initial_label','sign_in_with_members','staff_context']),
    ('principle_staging_customer_home', 'firm_access',
      ARRAY['continue_session','end_session','organization_features','own_profile','session_time']),
    ('principle_staging_customer_manager', 'firm_access',
      ARRAY['change_membership','member_directory','membership_ended']),
    ('principle_staging_customer_notices', 'protected_audit', ARRAY['observe_membership_notice']),
    ('principle_staging_customer_issuer', 'firm_access', ARRAY['pending_staff','staff_action','staff_delivery']),
    ('principle_staging_customer_sender', 'firm_access', ARRAY['accept_staff_handoff']),
    ('principle_staging_customer_observer', 'firm_access', ARRAY['finish_staff_send','reconcile_staff_send'])
  ), principals AS (
    SELECT r.*, p.namespace, p.routines FROM pg_roles r
    LEFT JOIN permitted p ON p.login = r.rolname
    WHERE starts_with(r.rolname, 'principle_staging_customer_')
  ), verified AS (
    SELECT r.oid FROM principals r
    WHERE r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND has_database_privilege(r.oid,current_database(),'CONNECT')
      AND NOT has_database_privilege(r.oid,current_database(),'CREATE,TEMP,CONNECT WITH GRANT OPTION')
      AND NOT EXISTS (
        SELECT FROM pg_auth_members m WHERE m.member = r.oid OR (m.roleid = r.oid AND NOT (
          m.member = (SELECT datdba FROM pg_database WHERE datname = current_database())
          AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option))
      )
      AND NOT EXISTS (SELECT FROM pg_namespace n WHERE has_schema_privilege(r.oid,n.oid,'CREATE'))
      AND has_schema_privilege(r.oid,r.namespace,'USAGE')
      AND NOT has_schema_privilege(r.oid,r.namespace,'USAGE WITH GRANT OPTION')
      AND NOT EXISTS (
        SELECT FROM pg_namespace n WHERE n.nspname IN ('firm_access','protected_audit','operator_test')
          AND n.nspname <> r.namespace AND has_schema_privilege(r.oid,n.oid,'USAGE'))
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('firm_access','protected_audit','operator_test','public') AND c.relkind IN ('r','v','m','p','f')
          AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')))
      AND (SELECT array_agg(p.proname::text ORDER BY p.proname COLLATE "C")
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname = r.namespace AND has_function_privilege(r.oid,p.oid,'EXECUTE')
      ) = r.routines
      AND NOT EXISTS (
        SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname IN ('firm_access','protected_audit','operator_test')
          AND (has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION')
            OR (n.nspname <> r.namespace AND has_function_privilege(r.oid,p.oid,'EXECUTE'))))
  )
  SELECT NOT EXISTS (SELECT FROM principals) OR (
      current_database() = 'principle_staging'
      AND (SELECT count(*) FROM principals) = (SELECT count(*) FROM permitted)
      AND (SELECT count(*) FROM verified) = (SELECT count(*) FROM permitted)
    ) INTO valid;
  IF valid IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected customer privileges';
  END IF;
END $customer$;
