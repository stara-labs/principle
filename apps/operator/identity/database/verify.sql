SELECT session_user = current_user AND firm_access.valid_operator_issuer()
  AND has_function_privilege('firm_access.change_operator_session(text,uuid,text,text,bytea,bigint,bigint)', 'EXECUTE')
  AND NOT has_function_privilege('firm_access.restricted_operator_login(oid)', 'EXECUTE') AS valid;
