SELECT
has_function_privilege('operator_test.receive(uuid,uuid,uuid,text)','execute')
AND has_function_privilege('firm_access.observe_initial(uuid,text)','execute') AS valid;
