-- Only the trusted verifier can read a label after matching signed identity
-- and current account standing. A recipient never receives the SQL grant.
SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.initial_label(firm uuid, invite uuid)
RETURNS text LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_name
    FROM firm_access.initial_context(firm, invite) context
    JOIN firm_access.initial_checks c ON c.approval_id = context.approval_id
    JOIN firm_access.initial_handoffs h ON h.invitation_id = context.invitation_id
    WHERE h.delivery <> 'failed'
$$;
REVOKE ALL ON FUNCTION firm_access.initial_label(uuid,uuid) FROM PUBLIC;
RESET ROLE;

-- The account reader runs outside the activation transaction. Serialize
-- consumption against reconciliation, without waiting past proof expiry.
SET LOCAL ROLE principle_access_owner;
CREATE FUNCTION firm_access.guard_initial_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT FROM firm_access.initial_checks WHERE approval_id = NEW.approval_id) THEN
    PERFORM FROM firm_access.initial_handoffs
      WHERE invitation_id = NEW.id AND delivery <> 'failed' FOR SHARE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'handoff unavailable'; END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION firm_access.guard_initial_delivery() FROM PUBLIC;
CREATE TRIGGER guard_initial_delivery BEFORE UPDATE OF consumed_at ON firm_access.invitations
  FOR EACH ROW WHEN (NEW.consumed_at IS NOT NULL) EXECUTE FUNCTION firm_access.guard_initial_delivery();
RESET ROLE;
