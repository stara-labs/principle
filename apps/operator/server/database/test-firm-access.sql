SELECT current_database() = 'principle_staging'
  AND session_user = 'principle_staging_operator_primary'
  AND coalesce(has_function_privilege(to_regprocedure('firm_access.prepare_test_firm(bytea,text)'), 'EXECUTE'), false)
  AS allowed;
