-- Disposable database only. Simulate upstream verification, then switch to
-- the exact backend principals for issue, receipt and acknowledgment.
SELECT gen_random_uuid() actor, gen_random_uuid() approval, gen_random_uuid() proof,
  sha256(uuid_send(gen_random_uuid())) digest \gset
INSERT INTO firm_access.operators VALUES ('principle_staging_operator_primary'::regrole,
  'principle_staging_operator_primary', :'actor', 'Example Operator', 'operator@example.test');
INSERT INTO firm_access.approvals(id,partner_id,administrator_name,work_email)
  VALUES (:'approval',gen_random_uuid(),'Example Admin','Named@example.test');
INSERT INTO firm_access.initial_checks VALUES (:'approval',:'actor',:'proof',now(),
  'existing_contact_confirmed','Example Firm',now(),now()+interval '5 minutes');
INSERT INTO firm_access.operator_sessions VALUES (:'digest',:'actor',now(),now()+interval '5 minutes',NULL);
SET SESSION AUTHORIZATION principle_staging_operator_primary;
SELECT * FROM firm_access.panel_issue(:'digest',:'approval',:'proof','Named@example.test',
  'initial_administrator_onboarding') \gset
\echo issuer cannot provision directly
SELECT 1/(NOT has_function_privilege('firm_access.provision(uuid)','execute'))::int;
\echo issuer cannot access sessions
SELECT 1/(NOT has_table_privilege('firm_access.operator_sessions','INSERT,UPDATE,DELETE,SELECT'))::int;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION principle_staging_operator_observer;
\echo observer cannot issue
SELECT 1/(NOT has_function_privilege('firm_access.panel_issue(bytea,uuid,uuid,text,text)','execute'))::int;
\echo observer cannot access receipts directly
SELECT 1/(NOT has_table_privilege('operator_test.receipts','INSERT,UPDATE,DELETE,SELECT'))::int;
\echo different mailbox rejected
SELECT 1/(NOT operator_test.receive(:'attempt',:'firm',:'invitation','Other@example.test'))::int;
\echo foreign domain rejected
SELECT 1/(NOT operator_test.receive(:'attempt',:'firm',:'invitation','Named@example.org'))::int;
RESET SESSION AUTHORIZATION;
BEGIN;
UPDATE firm_access.approvals SET retired=true WHERE id=:'approval';
SET LOCAL SESSION AUTHORIZATION principle_staging_operator_observer;
\echo retired approval rejected
SELECT 1/(NOT operator_test.receive(:'attempt',:'firm',:'invitation',:'address'))::int;
RESET SESSION AUTHORIZATION;
\echo no receipt after rejection
SELECT 1/(count(*)=0)::int FROM operator_test.receipts;
ROLLBACK;
SET SESSION AUTHORIZATION principle_staging_operator_observer;
\echo duplicate receipt accepted
SELECT 1/operator_test.receive(:'attempt',:'firm',:'invitation',:'address')::int FROM generate_series(1,2);
\echo protected observation accepted
SELECT 1/firm_access.observe_initial(:'attempt','accepted')::int;
\echo completed attempt rejected
SELECT 1/(NOT operator_test.receive(:'attempt',:'firm',:'invitation',:'address'))::int;
RESET SESSION AUTHORIZATION;
\echo exactly one receipt
SELECT 1/(count(*)=1)::int FROM operator_test.receipts;
