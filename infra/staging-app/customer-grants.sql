-- Separate private bootstrap only. The database owner must first provision
-- all seven isolated logins with CONNECT. No role or feature is created here.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'principle_staging' THEN
    RAISE EXCEPTION 'Unexpected customer database';
  END IF;
END $$;

SET LOCAL ROLE principle_access_owner;
GRANT USAGE ON SCHEMA firm_access TO principle_staging_customer_verifier,
  principle_staging_customer_home, principle_staging_customer_manager,
  principle_staging_customer_issuer, principle_staging_customer_sender, principle_staging_customer_observer;

GRANT EXECUTE ON FUNCTION
  firm_access.initial_context(uuid,uuid), firm_access.initial_label(uuid,uuid),
  firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea),
  firm_access.staff_context(uuid,uuid,text,text[]),
  firm_access.accept_staff(uuid,uuid,text,text,text,text,bigint,bigint,bytea,text,text[]),
  firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[])
  TO principle_staging_customer_verifier;
GRANT EXECUTE ON FUNCTION
  firm_access.organization_features(bytea,text[]), firm_access.own_profile(bytea,uuid,text[]),
  firm_access.end_session(bytea,uuid), firm_access.session_time(bytea,uuid), firm_access.continue_session(bytea,uuid)
  TO principle_staging_customer_home;
GRANT EXECUTE ON FUNCTION
  firm_access.member_directory(bytea,uuid,text[]), firm_access.membership_ended(bytea),
  firm_access.change_membership(bytea,uuid,uuid,uuid,text,uuid,text,text,text,text,text,bigint,bigint,text[])
  TO principle_staging_customer_manager;
GRANT EXECUTE ON FUNCTION
  firm_access.pending_staff(bytea,text,text,uuid[]), firm_access.staff_action(bytea,uuid,uuid,text,uuid,text),
  firm_access.staff_delivery(uuid,uuid)
  TO principle_staging_customer_issuer;
GRANT EXECUTE ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text)
  TO principle_staging_customer_sender;
GRANT EXECUTE ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid), firm_access.reconcile_staff_send(uuid,uuid)
  TO principle_staging_customer_observer;

SET LOCAL ROLE principle_audit_owner;
GRANT USAGE ON SCHEMA protected_audit TO principle_staging_customer_notices;
GRANT EXECUTE ON FUNCTION protected_audit.observe_membership_notice(uuid,text)
  TO principle_staging_customer_notices;
COMMIT;
