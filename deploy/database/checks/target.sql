SELECT current_setting('server_version_num')::int BETWEEN 170000 AND 179999
  AND (current_database() <> 'principle_staging' OR
    (session_user = 'principle_staging_migrator' AND current_user = session_user))
  AND NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'principle_staging_migrator' AND rolname = current_user
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
  AND (to_regclass('public._prisma_migrations') IS NOT NULL OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'firm_access', 'protected_audit')
      AND c.relkind IN ('r','p','v','m','S')
  )) AS valid,
  to_regclass('public._prisma_migrations') IS NOT NULL AS initialized;
