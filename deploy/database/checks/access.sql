-- Inspect only the catalogs. No read access to protected rows is required.
WITH namespaces AS (
  SELECT oid, nspowner, nspname, nspacl FROM pg_namespace
  WHERE (nspname, nspowner) IN (
    ('firm_access', 'principle_access_owner'::regrole),
    ('protected_audit', 'principle_audit_owner'::regrole)
  )
), relations AS (
  SELECT c.*, n.nspowner FROM namespaces n JOIN pg_class c ON n.oid = c.relnamespace
  WHERE c.relkind = 'r'
), routines AS (
  SELECT p.*, n.nspowner FROM namespaces n JOIN pg_proc p ON n.oid = p.pronamespace
), audit_writers AS (
  SELECT oid FROM routines WHERE proname IN ('account_event','record_verification','record_operator_session','record_entry','record_activation','record_return',
    'record_feature','record_membership','record_staff_issue','record_staff_acceptance','staff_failure')
), grants AS (
  SELECT r.*, a.grantee, a.is_grantable FROM routines r,
    LATERAL aclexplode(coalesce(r.proacl, acldefault('f', r.proowner))) a
  WHERE a.grantee <> r.proowner
)
SELECT (SELECT count(*) = 2 FROM namespaces)
  AND NOT EXISTS (
    SELECT FROM namespaces n, LATERAL aclexplode(n.nspacl) g
    WHERE g.grantee <> n.nspowner AND g.privilege_type = 'CREATE'
  )
  AND has_schema_privilege('principle_audit_owner','firm_access','USAGE')
  AND has_schema_privilege('principle_access_owner','protected_audit','USAGE')
  AND NOT EXISTS (
    SELECT FROM relations r WHERE r.relowner <> r.nspowner OR r.relrowsecurity OR r.relforcerowsecurity
  )
  AND NOT EXISTS (
    SELECT FROM routines r WHERE r.proowner <> r.nspowner OR has_function_privilege(0::oid, r.oid, 'EXECUTE')
  )
  AND NOT EXISTS (
    SELECT FROM grants g WHERE g.is_grantable OR g.grantee = to_regrole('principle_staging_runtime')
      OR g.proname = 'named_operator_session'
      OR (g.proname IN ('account_command','valid_account_service') AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_accounts'))
      OR (g.proname = 'directory_binding'
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_issuer')
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_primary')
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_backup'))
      OR (g.proname IN ('valid_operator_issuer','change_operator_session')
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_issuer'))
      OR (g.proname IN ('pending_verifications','confirm_recipient','prepare_test_firm')
        AND ((g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_primary')
              AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_operator_backup'))
          OR NOT EXISTS (SELECT FROM routines entry WHERE entry.proname = 'operator_binding'
            AND has_function_privilege(g.grantee,entry.oid,'EXECUTE'))))
      OR g.proname IN ('assign_synthetic','retire_synthetic','verification_session','eligible_invitation')
      OR g.proname IN ('restricted_operator_login','provision','seal_restoration','await_restoration_commit','rotate_session','member_included',
        'feature_enabled','feature_session','assigned_firms','included_feature','refresh_access_version','fresh_membership_proof','retire_member_offers')
      OR (g.proname IN ('member_directory','membership_ended','change_membership')
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_customer_manager'))
      OR (g.proname = 'customer_binding'
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_customer_verifier'))
      OR (g.proname = 'observe_membership_notice'
        AND g.grantee IS DISTINCT FROM to_regrole('principle_staging_customer_notices'))
      OR (g.proname IN ('pending_staff_for_session','pending_staff','staff_delivery')
        AND g.grantee <> 'principle_staff_issuer'::regrole
        AND (g.proname = 'pending_staff_for_session'
          OR g.grantee IS DISTINCT FROM to_regrole('principle_staging_customer_issuer')))
      OR (g.oid IN (SELECT oid FROM audit_writers) AND g.grantee <> 'principle_access_owner'::regrole)
      OR (g.proname IN ('panel_features','panel_set_feature','organization_features')
        AND (g.proname <> 'organization_features' OR g.grantee IS DISTINCT FROM to_regrole('principle_staging_customer_home'))
        AND NOT EXISTS (
          SELECT FROM routines entry WHERE entry.proname = CASE g.proname
            WHEN 'organization_features' THEN 'organization_entry_with_members' ELSE 'operator_binding' END
            AND has_function_privilege(g.grantee,entry.oid,'EXECUTE')
        ))
  )
  AND NOT EXISTS (
    SELECT FROM audit_writers writer
    WHERE NOT has_function_privilege('principle_access_owner', writer.oid, 'EXECUTE')
  ) AS valid;
