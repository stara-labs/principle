-- Only the dedicated PostgreSQL 17 staging owner may hold ADMIN without SET or INHERIT.
WITH principals AS (
  SELECT * FROM pg_roles WHERE rolname IN ('principle_access_owner','principle_audit_owner',
    'principle_staff_issuer','principle_staff_sender','principle_staff_observer')
), staging_owner AS (
  SELECT o.oid, current_setting('server_version_num')::int BETWEEN 170000 AND 179999
    AND o.rolcanlogin AND o.rolcreaterole AND NOT o.rolreplication AND NOT o.rolbypassrls
    AND o.rolname NOT IN (current_user, session_user, 'principle_staging_runtime')
    AND o.rolname !~ '^principle_staging_operator_'
    AND NOT EXISTS (SELECT FROM pg_auth_members a WHERE a.roleid = o.oid) AS eligible
  FROM pg_database d JOIN pg_roles o ON o.oid = d.datdba
  WHERE d.datname = current_database() AND d.datname = 'principle_staging' AND NOT o.rolsuper
)
SELECT count(*) = 5 AND bool_and(
  NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
  AND rolcanlogin = (rolname LIKE 'principle_staff_%')
  -- The shared migration check verifies the fresh installer's exact grant.
  AND NOT EXISTS (
    SELECT FROM pg_auth_members m WHERE m.member = r.oid AND (
      current_database() <> 'principle_staging' OR r.rolcanlogin
      OR m.roleid IS DISTINCT FROM to_regrole('principle_schema_installer')
    )
  )
  AND (current_database() <> 'principle_staging' OR (
    EXISTS (SELECT FROM staging_owner WHERE eligible)
    AND NOT has_database_privilege(r.oid, current_database(), 'CONNECT, TEMP')
    AND (NOT r.rolcanlogin OR NOT has_database_privilege(r.oid, current_database(), 'CREATE'))
    AND NOT pg_has_role(to_regrole('principle_staging_runtime'), r.oid, 'MEMBER')
    AND NOT pg_has_role(to_regrole('principle_staging_migrator'), r.oid, 'USAGE')
    -- Schema owners can be administered by the approved custodian. Only
    -- the migrator may SET ROLE for reviewed DDL, never inherit or delegate.
    AND NOT EXISTS (
      SELECT FROM pg_auth_members m WHERE m.roleid = r.oid AND NOT (
        (m.member IN (SELECT oid FROM staging_owner)
          AND NOT m.set_option AND NOT m.inherit_option)
        OR (m.member = to_regrole('principle_staging_migrator') AND NOT r.rolcanlogin
          AND NOT m.admin_option AND NOT m.inherit_option AND m.set_option)
      )
    )
  ))
  AND (NOT rolcanlogin OR (
    CASE WHEN EXISTS (SELECT FROM staging_owner) THEN (
      SELECT count(*) = 1 AND bool_and(o.eligible AND m.member = o.oid
        AND m.grantor = (SELECT relowner FROM pg_class WHERE oid = 'pg_auth_members'::regclass)
        AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)
      FROM pg_auth_members m CROSS JOIN staging_owner o WHERE m.roleid = r.oid
    ) ELSE NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid = r.oid) END
    AND has_schema_privilege(r.oid,'firm_access','USAGE')
    AND NOT has_schema_privilege(r.oid,'firm_access','CREATE')
    AND NOT has_schema_privilege(r.oid,'protected_audit','USAGE, CREATE')
    AND NOT EXISTS (
      SELECT FROM pg_class t WHERE t.relnamespace IN ('firm_access'::regnamespace,'protected_audit'::regnamespace)
        AND t.relkind IN ('r','v','p') AND
          (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')))
    AND (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace = 'firm_access'::regnamespace AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
      IS NOT DISTINCT FROM CASE r.rolname
        WHEN 'principle_staff_issuer' THEN ARRAY['pending_staff','staff_action','staff_delivery']
        WHEN 'principle_staff_sender' THEN ARRAY['accept_staff_handoff']
        WHEN 'principle_staff_observer' THEN ARRAY['finish_staff_send','reconcile_staff_send'] END
  ))
) AS valid FROM principals r;
