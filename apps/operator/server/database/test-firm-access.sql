SELECT current_database() = 'principle_staging'
  AND session_user IN ('principle_staging_operator_primary', 'principle_staging_operator_backup')
  AND coalesce(has_function_privilege(to_regprocedure('firm_access.prepare_test_firm(bytea,text)'), 'EXECUTE'), false)
  AS allowed;
