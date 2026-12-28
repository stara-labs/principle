-- Shared by the restricted runner and the OID-checked owner procedures.
-- Check who can switch roles in both directions before any reviewed DDL.
DO $migration_access$
DECLARE
  owner_id oid;
  system_grantor oid := (SELECT relowner FROM pg_class WHERE oid = 'pg_auth_members'::regclass);
  installer oid := to_regrole('principle_schema_installer');
  installing boolean := false;
  migrator oid;
  schema_owner oid;
  protected_schema text;
  expected_role text;
BEGIN
  IF current_database() <> 'principle_staging' THEN
    RETURN;
  END IF;

  SELECT datdba INTO STRICT owner_id FROM pg_database WHERE datname = current_database();
  SELECT oid INTO STRICT migrator FROM pg_roles
    WHERE rolname = 'principle_staging_migrator' AND rolcanlogin
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls);

  IF current_user <> session_user OR session_user::regrole NOT IN (owner_id, migrator)
     OR NOT EXISTS (
       SELECT FROM pg_roles WHERE oid = owner_id AND rolcanlogin AND rolcreaterole
         AND NOT (rolsuper OR rolreplication OR rolbypassrls)
         AND rolname <> 'principle_staging_runtime' AND rolname !~ '^principle_(staff_|staging_operator_)'
     ) OR EXISTS (SELECT FROM pg_auth_members WHERE roleid = owner_id) THEN
    RAISE EXCEPTION 'Unexpected staging owner or session';
  END IF;

  IF has_database_privilege(migrator, current_database(), 'CREATE,TEMP')
     OR (SELECT count(*) FROM pg_auth_members WHERE member = migrator) <> 2
     OR EXISTS (
       SELECT FROM pg_auth_members WHERE roleid = migrator
         AND (grantor <> system_grantor OR member <> owner_id OR NOT admin_option OR set_option OR inherit_option)
     ) THEN
    RAISE EXCEPTION 'Unexpected migration authority';
  END IF;

  -- Only a fresh installation gets CREATE via the scoped installer. The
  -- previous staging database has neither this role nor standing CREATE.
  IF installer IS NOT NULL THEN
    installing := has_database_privilege(installer, current_database(), 'CREATE');
    IF NOT EXISTS (
      SELECT FROM pg_roles WHERE oid = installer
        AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
    ) OR EXISTS (SELECT FROM pg_auth_members WHERE member = installer)
      OR EXISTS (
        SELECT FROM pg_auth_members WHERE roleid = installer AND NOT (
          (member = owner_id AND grantor = system_grantor AND admin_option AND NOT set_option AND NOT inherit_option)
          OR (installing AND member IN ('principle_access_owner'::regrole, 'principle_audit_owner'::regrole)
              AND grantor = owner_id AND inherit_option AND NOT set_option AND NOT admin_option)
        )
      ) THEN
      RAISE EXCEPTION 'Unexpected installer privileges';
    END IF;
  END IF;
  IF session_user::regrole = owner_id AND installing THEN
    RAISE EXCEPTION 'Retire schema creation privileges before operator setup';
  END IF;
  IF NOT installing AND to_regclass('public._prisma_migrations') IS NULL THEN
    RAISE EXCEPTION 'Expected an approved initial installation';
  END IF;

  FOR protected_schema, expected_role IN VALUES
    ('firm_access', 'principle_access_owner'),
    ('protected_audit', 'principle_audit_owner')
  LOOP
    SELECT oid INTO STRICT schema_owner FROM pg_roles
      WHERE rolname = expected_role
        AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls);

    IF (SELECT count(*) FROM pg_auth_members WHERE member = schema_owner) <> installing::integer
       OR (installing AND NOT pg_has_role(schema_owner, installer, 'USAGE'))
       OR has_database_privilege(schema_owner, current_database(), 'CONNECT,TEMP') THEN
      RAISE EXCEPTION 'Unexpected schema owner privileges';
    END IF;

    -- PostgreSQL 17 keeps a separate, inert self-grant after panel setup
    -- revokes SET. Only the system ADMIN and migrator SET rows give rights.
    IF NOT (
      SELECT count(*) FILTER (WHERE admin_option) = 1
        AND count(*) FILTER (WHERE set_option) = 1
        AND bool_and(NOT inherit_option AND (
          (grantor = system_grantor AND member = owner_id AND admin_option AND NOT set_option)
          OR (grantor = owner_id AND member = migrator AND NOT admin_option AND set_option)
          OR (protected_schema = 'firm_access' AND grantor = owner_id AND member = owner_id
              AND NOT admin_option AND NOT set_option)
        ))
      FROM pg_auth_members WHERE roleid = schema_owner
    ) THEN
      RAISE EXCEPTION 'Expected only the reviewed schema owner grants';
    END IF;

    -- Installation creates both schemas. Adoption must never bless a missing
    -- or foreign schema. Owner operations require CREATE to be retired first.
    IF session_user::regrole = owner_id OR to_regclass('public._prisma_migrations') IS NOT NULL THEN
      IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = protected_schema AND nspowner = schema_owner) THEN
        RAISE EXCEPTION 'Unexpected schema ownership';
      END IF;
    END IF;
    IF has_database_privilege(schema_owner, current_database(), 'CREATE') <> installing
       OR EXISTS (
         SELECT FROM pg_database d, LATERAL aclexplode(d.datacl) a WHERE d.datname = current_database()
           AND a.grantee = schema_owner AND a.privilege_type = 'CREATE'
       ) THEN
      RAISE EXCEPTION 'Unexpected schema creation privileges';
    END IF;
  END LOOP;
END
$migration_access$;
