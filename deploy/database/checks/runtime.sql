-- Services only read the readiness sentinel and synthetic demonstration data.
WITH managed AS (
  SELECT oid, relowner, relname, relkind, relpersistence, relrowsecurity, relforcerowsecurity, relhasrules
  FROM pg_class WHERE relnamespace = 'public'::regnamespace
    AND relname IN ('database_readiness','synthetic_records','_prisma_migrations')
), runtime AS (
  SELECT * FROM pg_roles WHERE rolname = 'principle_staging_runtime'
)
SELECT (SELECT count(*) = 3 AND bool_and(relkind = 'r' AND relpersistence = 'p'
    AND relowner = current_user::regrole AND NOT (relrowsecurity OR relforcerowsecurity OR relhasrules)) FROM managed)
  AND NOT EXISTS (
    SELECT FROM pg_inherits WHERE inhparent IN (SELECT oid FROM managed) OR inhrelid IN (SELECT oid FROM managed)
  )
  AND (current_database() <> 'principle_staging' OR EXISTS (SELECT FROM runtime))
  AND NOT EXISTS (
    SELECT FROM runtime r
    WHERE NOT r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      OR (current_database() = 'principle_staging' AND (
        has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
        OR EXISTS (SELECT FROM pg_namespace n WHERE has_schema_privilege(r.oid, n.oid, 'CREATE'))
        OR has_schema_privilege(r.oid, 'firm_access', 'USAGE')
        OR has_schema_privilege(r.oid, 'protected_audit', 'USAGE')
      ))
      OR NOT has_database_privilege(r.oid, current_database(), 'CONNECT')
      OR NOT has_schema_privilege(r.oid, 'public', 'USAGE')
      OR has_schema_privilege(r.oid, 'public', 'CREATE')
      OR has_any_column_privilege(r.oid, 'public._prisma_migrations', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid, 'public._prisma_migrations', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR EXISTS (
        SELECT FROM unnest(ARRAY['public.database_readiness', 'public.synthetic_records']) AS t
        WHERE NOT has_table_privilege(r.oid, t, 'SELECT')
          OR has_table_privilege(r.oid, t, 'SELECT WITH GRANT OPTION,DELETE,TRUNCATE,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(r.oid, t, 'SELECT WITH GRANT OPTION,INSERT,UPDATE,REFERENCES')
      )
  ) AS valid;
