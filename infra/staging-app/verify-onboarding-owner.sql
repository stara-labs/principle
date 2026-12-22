-- Included inside the caller's transaction. Both expected OIDs come from
-- the independently approved baseline, never from a discovery query here.
SELECT EXISTS (
  SELECT FROM pg_database d JOIN pg_roles owner ON owner.oid = d.datdba
  WHERE current_setting('server_version_num')::int BETWEEN 170000 AND 179999
    AND current_database() = 'principle_staging' AND d.datname = current_database()
    AND d.oid = :'expected_database_oid'::oid AND owner.oid = :'expected_owner_oid'::oid
    AND current_user = session_user AND owner.rolname = session_user
    AND owner.rolcanlogin AND owner.rolcreaterole AND NOT owner.rolsuper
    AND NOT owner.rolreplication AND NOT owner.rolbypassrls
    AND owner.rolname NOT IN ('principle_staging_migrator', 'principle_staging_runtime')
    AND owner.rolname !~ '^principle_(staff_|staging_operator_)'
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid = owner.oid)
) AS approved_owner \gset
\if :approved_owner
\else
  DO $$ BEGIN RAISE EXCEPTION 'Approved PostgreSQL 17 staging owner and database required'; END $$;
\endif
