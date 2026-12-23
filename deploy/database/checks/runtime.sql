-- Services only read the readiness sentinel and synthetic demonstration data.
WITH runtime AS (
  SELECT * FROM pg_roles WHERE rolname = 'principle_staging_runtime'
)
SELECT (SELECT count(*) = 1 FROM public.database_readiness WHERE id = 1)
  AND (current_database() <> 'principle_staging' OR EXISTS (SELECT FROM runtime))
  AND NOT EXISTS (
    SELECT FROM runtime r
    WHERE NOT r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      OR NOT has_database_privilege(r.oid, current_database(), 'CONNECT')
      OR NOT has_schema_privilege(r.oid, 'public', 'USAGE')
      OR has_schema_privilege(r.oid, 'public', 'CREATE')
      OR has_any_column_privilege(r.oid, 'public._prisma_migrations', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid, 'public._prisma_migrations', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR EXISTS (
        SELECT FROM unnest(ARRAY['public.database_readiness', 'public.synthetic_records']) AS t
        WHERE NOT has_table_privilege(r.oid, t, 'SELECT')
          OR has_table_privilege(r.oid, t, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(r.oid, t, 'INSERT,UPDATE,REFERENCES')
      )
  ) AS valid;
