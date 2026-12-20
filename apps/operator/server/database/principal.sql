SELECT firm_access.operator_binding($1,$2)
AND has_function_privilege('firm_access.operator_queue(bytea)','execute')
AND has_function_privilege('firm_access.panel_issue(bytea,uuid,uuid,text,text)','execute')
AND NOT has_function_privilege('firm_access.provision(uuid)','execute')
AND NOT has_function_privilege('firm_access.observe_initial(uuid,text)','execute')
AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=session_user::regrole)
AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND
  (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN ('firm_access','protected_audit','operator_test') AND c.relkind IN ('r','p')
    AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN'))) AS valid;
