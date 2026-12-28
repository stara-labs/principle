SELECT current_setting('server_version_num')::int BETWEEN 170000 AND 179999
  AND (current_database() <> 'principle_staging' OR
    (session_user = 'principle_staging_migrator' AND current_user = session_user))
  AND NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'principle_staging_migrator' AND rolname = current_user
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
  AND (session_user <> 'principle_staging_migrator' OR current_database() = 'principle_staging')
  -- Reject foreign history and grants before reading or extending the ledger.
  AND NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = to_regclass('public._prisma_migrations')
      AND (c.relowner <> current_user::regrole OR c.relkind <> 'r' OR c.relrowsecurity OR c.relforcerowsecurity
        OR EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee <> c.relowner)
        OR EXISTS (
          SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl) g
          WHERE a.attrelid = c.oid AND g.grantee <> c.relowner
        ))
  )
  AND (to_regclass('public._prisma_migrations') IS NOT NULL OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'firm_access', 'protected_audit')
      AND c.relkind IN ('r','p','v','m','S')
  )) AS valid,
  to_regclass('public._prisma_migrations') IS NOT NULL AS initialized,
  (current_database() = 'principle_staging' AND EXISTS (
    SELECT FROM pg_roles r WHERE r.rolname IN ('principle_access_owner', 'principle_audit_owner')
      AND has_database_privilege(r.oid, current_database(), 'CREATE')
  )) AS creating_schemas;
