-- Inspect the pre-onboarding role graph as the approved database owner.
-- Report only booleans. The role and database OIDs came from a separate review.
WITH owner AS (
  SELECT r.* FROM pg_roles r JOIN pg_database d ON d.datdba = r.oid
  WHERE d.datname = current_database() AND r.oid = $1::oid
    AND r.rolname = current_user AND r.rolcanlogin AND r.rolcreaterole
    AND NOT (r.rolsuper OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid = r.oid)
), workloads AS (
  SELECT r.* FROM pg_roles r
  WHERE (r.rolname = 'principle_staging_migrator' AND r.oid = $2::oid)
     OR (r.rolname = 'principle_staging_runtime' AND r.oid = $3::oid)
), bindings AS (
  SELECT m.*, m.grantor = (SELECT relowner FROM pg_class
    WHERE oid = 'pg_auth_members'::regclass) AS system_grant
  FROM pg_auth_members m
  WHERE m.roleid IN (SELECT oid FROM workloads) OR m.member = $1::oid
)
SELECT
  EXISTS (SELECT FROM owner) AS owner,
  (SELECT rolcreatedb FROM owner) AS owner_createdb,
  (SELECT rolinherit FROM owner) AS owner_inherit,
  (SELECT count(*) = 2 AND bool_and(
      rolcanlogin AND rolinherit AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = w.oid)
      AND has_database_privilege(w.oid, current_database(), 'CONNECT')
      AND NOT has_database_privilege(w.oid, current_database(), 'CONNECT WITH GRANT OPTION, CREATE, TEMP')
      AND has_schema_privilege(w.oid, 'public', 'USAGE')
      AND NOT has_schema_privilege(w.oid, 'public', 'USAGE WITH GRANT OPTION, CREATE WITH GRANT OPTION')
      AND has_schema_privilege(w.oid, 'public', 'CREATE') = (w.oid = $2::oid))
    FROM workloads w) AS workloads,
  -- No unrelated or public grants on this database or its public schema.
  NOT EXISTS (SELECT FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
    WHERE d.datname = current_database() AND a.grantee NOT IN (d.datdba, $2::oid, $3::oid))
    AND NOT EXISTS (SELECT FROM pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
      WHERE n.nspname = 'public' AND a.grantee NOT IN (n.nspowner, $2::oid, $3::oid))
    AND (SELECT nspowner = 'pg_database_owner'::regrole FROM pg_namespace WHERE nspname = 'public')
    AS scope,
  -- PostgreSQL 17 can retain an inert, owner-issued edge after bootstrap
  -- revokes SET on the migrator. Only the two system grants confer ADMIN.
  (SELECT count(DISTINCT roleid) FILTER (WHERE system_grant AND admin_option) = 2
    AND bool_and(member = $1::oid AND roleid IN ($2::oid, $3::oid)
      AND NOT (set_option OR inherit_option)
      AND ((system_grant AND admin_option)
        OR (grantor = $1::oid AND roleid = $2::oid AND NOT admin_option)))
    FROM bindings) AS bindings,
  NOT EXISTS (SELECT FROM pg_roles
    WHERE rolname IN ('principle_access_owner','principle_audit_owner')
      OR rolname ~ '^principle_(staff_|staging_operator_)')
    AND NOT EXISTS (SELECT FROM pg_namespace
      WHERE nspname IN ('firm_access','protected_audit','operator_test')) AS before_onboarding;
