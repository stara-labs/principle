-- Pending, after firm-access.sql. Install as a separate non-login audit owner.
BEGIN;
CREATE SCHEMA protected_audit;
REVOKE ALL ON SCHEMA protected_audit FROM PUBLIC;

-- Restricted core. The source receipt ID correlates one invocation, including
-- a replay. No dependency on mutable login mappings or receipt retention.
CREATE TABLE protected_audit.events (
  receipt_id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  organization_id uuid NOT NULL REFERENCES firm_access.organizations (id),
  invitation_id uuid NOT NULL,
  cancelled_invitation_id uuid,
  actor_id uuid NOT NULL,
  verified_email text COLLATE "C" NOT NULL CHECK (
    length(verified_email) <= 254 AND
    verified_email ~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9-]+([.][A-Za-z0-9-]+)+$'
  ),
  actor_role text NOT NULL DEFAULT 'provisioning_operator',
  source text NOT NULL DEFAULT 'firm_access.provision',
  action text NOT NULL DEFAULT 'organization.provision_and_invite',
  reason text NOT NULL DEFAULT 'initial_administrator_onboarding'
    CHECK (reason = 'initial_administrator_onboarding'),
  outcome text NOT NULL,
  CHECK ((source = 'firm_access.provision' AND actor_role = 'provisioning_operator'
          AND action = 'organization.provision_and_invite' AND outcome IN ('created', 'replaced', 'replayed'))
      OR (source = 'firm_access.activate' AND actor_role = 'administrator'
          AND action = 'invitation.accept_activate_and_start_session' AND outcome = 'activated')),
  CHECK ((outcome = 'replaced') = (cancelled_invitation_id IS NOT NULL))
);
REVOKE ALL ON protected_audit.events FROM PUBLIC;

-- The command holds the operator, approval, Organization and invitation
-- locks through this AFTER trigger. Never accept a caller-supplied payload.
CREATE FUNCTION protected_audit.record_provisioning() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_RELID <> 'firm_access.events'::regclass OR TG_OP <> 'INSERT' OR TG_WHEN <> 'AFTER' THEN
    RAISE EXCEPTION 'invalid audit source';
  END IF;

  INSERT INTO protected_audit.events
    (receipt_id, organization_id, invitation_id, cancelled_invitation_id, actor_id, verified_email, outcome)
  SELECT NEW.id, org.id, inv.id, previous.id, actor.actor_id, actor.verified_email, NEW.outcome
  FROM firm_access.operators actor
  JOIN pg_catalog.pg_roles login ON login.oid = actor.login_oid AND login.rolname = actor.login_name
  JOIN firm_access.organizations org ON org.id = NEW.organization_id
  JOIN firm_access.invitations inv ON inv.organization_id = org.id AND inv.id = NEW.invitation_id
  JOIN firm_access.approvals approval ON approval.id = inv.approval_id AND approval.partner_id = org.partner_id
  LEFT JOIN firm_access.invitations previous ON previous.id = NEW.cancelled_invitation_id
    AND previous.organization_id = org.id AND previous.id = approval.replaces
    AND previous.cancelled_at IS NOT NULL
  WHERE previous.id IS NOT DISTINCT FROM NEW.cancelled_invitation_id
    AND login.rolname = session_user AND actor.login_oid = NEW.login_oid
    AND actor.actor_id = NEW.actor_id AND actor.verified_email = NEW.operator_email
    AND approval.id = NEW.approval_id AND NOT approval.retired AND inv.cancelled_at IS NULL
    AND NEW.action = 'organization.provision_and_invite'
    AND NEW.reason = 'initial_administrator_onboarding';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid audit attribution';
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Abort the command without exposing failed rows or database diagnostics.
  RAISE EXCEPTION 'protected audit write failed';
END
$$;
REVOKE ALL ON FUNCTION protected_audit.record_provisioning() FROM PUBLIC;

CREATE TRIGGER audit_provisioning AFTER INSERT ON firm_access.events
  FOR EACH ROW WHEN (NEW.outcome IN ('created', 'replaced', 'replayed'))
  EXECUTE FUNCTION protected_audit.record_provisioning();
COMMIT;
