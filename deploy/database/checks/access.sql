-- Inspect only the catalogs. No read access to protected rows is required.
WITH namespaces AS (
  SELECT oid, nspowner, nspname FROM pg_namespace
  WHERE (nspname, nspowner) IN (
    ('firm_access', 'principle_access_owner'::regrole),
    ('protected_audit', 'principle_audit_owner'::regrole)
  )
), relations AS (
  SELECT c.*, n.nspowner FROM namespaces n JOIN pg_class c ON n.oid = c.relnamespace
  WHERE c.relkind = 'r'
), routines AS (
  SELECT p.*, n.nspowner FROM namespaces n JOIN pg_proc p ON n.oid = p.pronamespace
), grants AS (
  SELECT r.*, a.grantee, a.is_grantable FROM routines r,
    LATERAL aclexplode(coalesce(r.proacl, acldefault('f', r.proowner))) a
  WHERE a.grantee <> r.proowner
)
SELECT (SELECT count(*) = 2 FROM namespaces)
  AND NOT EXISTS (
    SELECT FROM relations r WHERE r.relowner <> r.nspowner
      OR EXISTS (
        SELECT FROM aclexplode(r.relacl) a WHERE a.grantee <> r.relowner AND NOT (
          a.grantee = 'principle_audit_owner'::regrole AND NOT a.is_grantable
          AND r.nspowner = 'principle_access_owner'::regrole
          AND (r.relname, a.privilege_type) IN (
            ('initial_checks','SELECT'), ('events','TRIGGER'), ('initial_handoffs','TRIGGER')
          )
        )
      )
      OR EXISTS (
        SELECT FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
        WHERE c.attrelid = r.oid AND a.grantee <> r.relowner
          AND (a.grantee <> 'principle_audit_owner'::regrole OR a.privilege_type NOT IN ('SELECT','REFERENCES') OR a.is_grantable)
      )
  )
  AND NOT EXISTS (
    SELECT FROM routines r WHERE r.proowner <> r.nspowner OR has_function_privilege(0::oid, r.oid, 'EXECUTE')
  )
  AND NOT EXISTS (
    SELECT FROM grants g WHERE g.is_grantable OR g.grantee = to_regrole('principle_staging_runtime')
      OR g.proname IN ('provision','seal_restoration','await_restoration_commit','rotate_session',
        'feature_enabled','feature_session','assigned_firms','included_feature','member_directory',
        'membership_ended','change_membership','refresh_access_version','fresh_membership_proof',
        'retire_member_offers','observe_membership_notice')
      OR (g.proname IN ('pending_staff_for_session','pending_staff','staff_delivery')
        AND g.grantee <> 'principle_staff_issuer'::regrole)
      OR (g.proname IN ('record_feature','record_membership') AND g.grantee <> 'principle_access_owner'::regrole)
      OR (g.proname IN ('panel_features','panel_set_feature','organization_features')
        AND NOT EXISTS (
          SELECT FROM routines entry WHERE entry.proname = CASE g.proname
            WHEN 'organization_features' THEN 'organization_entry_with_members' ELSE 'operator_binding' END
            AND has_function_privilege(g.grantee,entry.oid,'EXECUTE')
        ))
  )
  AND NOT EXISTS (
    SELECT FROM routines r WHERE r.proname IN ('record_entry','record_activation','record_return','record_feature',
      'record_membership','record_staff_issue','record_staff_acceptance','staff_failure')
      AND NOT has_function_privilege('principle_access_owner', r.oid, 'EXECUTE')
  ) AS valid;
