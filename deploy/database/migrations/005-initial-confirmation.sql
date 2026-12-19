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
