BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE TRIGGER await_restoration_commit BEFORE UPDATE OF active ON firm_access.organizations
  FOR EACH ROW WHEN (((NOT old.active) AND new.active))
  EXECUTE FUNCTION firm_access.await_restoration_commit();

CREATE TRIGGER guard_initial_delivery BEFORE UPDATE OF consumed_at ON firm_access.invitations
  FOR EACH ROW WHEN ((new.consumed_at IS NOT NULL))
  EXECUTE FUNCTION firm_access.guard_initial_delivery();

CREATE TRIGGER guard_membership BEFORE INSERT OR DELETE OR UPDATE ON firm_access.memberships
  FOR EACH ROW
  EXECUTE FUNCTION firm_access.guard_membership();

CREATE TRIGGER immutable_approval BEFORE UPDATE ON firm_access.approvals
  FOR EACH ROW
  EXECUTE FUNCTION firm_access.keep_approved_recipient();

CREATE TRIGGER invalidate_firm AFTER UPDATE OF active ON firm_access.organizations
  FOR EACH ROW WHEN ((old.active AND (NOT new.active)))
  EXECUTE FUNCTION firm_access.invalidate_sessions();

CREATE TRIGGER invalidate_member AFTER UPDATE OF active ON firm_access.memberships
  FOR EACH ROW WHEN ((old.active AND (NOT new.active)))
  EXECUTE FUNCTION firm_access.invalidate_sessions();

CREATE TRIGGER refresh_address_version AFTER UPDATE OF verified_email ON firm_access.identities
  FOR EACH ROW WHEN ((old.verified_email IS DISTINCT FROM new.verified_email))
  EXECUTE FUNCTION firm_access.refresh_access_version();

CREATE TRIGGER refresh_member_version BEFORE UPDATE OF active, removed_at, role, display_name ON firm_access.memberships
  FOR EACH ROW
  EXECUTE FUNCTION firm_access.refresh_access_version();

SET LOCAL ROLE principle_audit_owner;

CREATE TRIGGER audit_initial_delivery AFTER INSERT OR UPDATE ON firm_access.initial_handoffs
  FOR EACH ROW
  EXECUTE FUNCTION protected_audit.record_initial_delivery();

CREATE TRIGGER audit_provisioning AFTER INSERT ON firm_access.events
  FOR EACH ROW WHEN ((new.outcome = ANY (ARRAY['created'::text, 'replaced'::text, 'replayed'::text])))
  EXECUTE FUNCTION protected_audit.record_provisioning();

CREATE TRIGGER bind_diagnostic BEFORE INSERT ON protected_audit.diagnostics
  FOR EACH ROW
  EXECUTE FUNCTION protected_audit.bind_diagnostic();

COMMIT;
