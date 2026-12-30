SELECT session_user=current_user AND firm_access.valid_account_service()
  AND has_function_privilege('firm_access.account_command(text,text,text,bytea,text,text,bytea,uuid,text,uuid)', 'EXECUTE') AS valid;
