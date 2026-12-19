-- Pending private migration. No startup registration, login, grants or initial data.
BEGIN;
CREATE SCHEMA firm_access;
REVOKE ALL ON SCHEMA firm_access FROM PUBLIC;

CREATE TABLE firm_access.operators (
  login_oid oid PRIMARY KEY,
  login_name name NOT NULL UNIQUE,
  actor_id uuid NOT NULL UNIQUE,
  operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
  verified_email text NOT NULL UNIQUE CHECK (btrim(verified_email) <> '')
);

-- A trusted onboarding authority supplies a new approval for each verified
-- name/address or reissue. Retire the old approval; never retarget it.
CREATE TABLE firm_access.approvals (
  id uuid PRIMARY KEY,
  partner_id uuid NOT NULL,
  administrator_name text NOT NULL CHECK (btrim(administrator_name) <> ''),
  work_email text COLLATE "C" NOT NULL CHECK (
    length(work_email) <= 254 AND
    work_email ~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9-]+([.][A-Za-z0-9-]+)+$'
  ),
  replaces uuid,
  retired boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX current_approval ON firm_access.approvals (partner_id) WHERE NOT retired;

CREATE TABLE firm_access.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  invitation_minutes integer NOT NULL DEFAULT 10 CHECK (invitation_minutes BETWEEN 5 AND 60)
);

CREATE TABLE firm_access.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES firm_access.organizations,
  approval_id uuid NOT NULL UNIQUE REFERENCES firm_access.approvals,
  administrator_name text NOT NULL,
  work_email text COLLATE "C" NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  cancelled_at timestamptz,
  consumed_at timestamptz,
  CHECK (consumed_at IS NULL OR (cancelled_at IS NULL AND consumed_at >= issued_at AND consumed_at < expires_at)),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX current_initial_invitation ON firm_access.invitations (organization_id)
  WHERE cancelled_at IS NULL;

-- Restricted transactional evidence. No general audit reader or delivery material.
CREATE TABLE firm_access.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  login_oid oid NOT NULL,
  actor_id uuid,
  operator_email text,
  action text NOT NULL DEFAULT 'organization.provision_and_invite',
  reason text NOT NULL DEFAULT 'initial_administrator_onboarding',
  approval_id uuid,
  organization_id uuid,
  invitation_id uuid,
  cancelled_invitation_id uuid,
  lifetime_minutes integer,
  outcome text NOT NULL CHECK (outcome IN ('created', 'replaced', 'replayed', 'failed', 'denied'))
);

CREATE FUNCTION firm_access.provision(request_id uuid)
RETURNS TABLE (outcome text, organization_id uuid, invitation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  caller constant oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
  actor firm_access.operators%ROWTYPE;
  approved firm_access.approvals%ROWTYPE;
  firm firm_access.organizations%ROWTYPE;
  previous firm_access.invitations%ROWTYPE;
  issued timestamptz;
  cancelled uuid;
BEGIN
  outcome := 'denied';
  SELECT * INTO actor FROM firm_access.operators
    WHERE login_oid = caller AND login_name = session_user FOR SHARE;
  IF FOUND THEN
    -- Serialize this partner's requests and retirement of this approval.
    SELECT * INTO approved FROM firm_access.approvals
      WHERE id = request_id AND NOT retired FOR UPDATE;
    IF FOUND THEN
      BEGIN
        SELECT * INTO firm FROM firm_access.organizations
          WHERE partner_id = approved.partner_id FOR UPDATE;
        IF NOT FOUND AND approved.replaces IS NULL THEN
          INSERT INTO firm_access.organizations (partner_id)
            VALUES (approved.partner_id) RETURNING * INTO firm;
        END IF;

        SELECT * INTO previous FROM firm_access.invitations i
          WHERE i.organization_id = firm.id AND i.cancelled_at IS NULL FOR UPDATE;
        issued := clock_timestamp();
        -- Consumption is terminal, including after suspension or a fresh approval.
        IF NOT firm.active OR previous.consumed_at IS NOT NULL THEN
          outcome := 'denied';
        ELSIF previous.approval_id = request_id THEN
          IF previous.expires_at > issued AND previous.work_email = approved.work_email
             AND previous.administrator_name = approved.administrator_name THEN
            outcome := 'replayed';
            invitation_id := previous.id;
          END IF;
        ELSIF firm.id IS NOT NULL AND previous.id IS NOT DISTINCT FROM approved.replaces THEN
          IF previous.id IS NOT NULL THEN
            UPDATE firm_access.invitations SET cancelled_at = issued
              WHERE id = previous.id RETURNING id INTO cancelled;
            outcome := 'replaced';
          ELSE
            outcome := 'created';
          END IF;
          INSERT INTO firm_access.invitations
            (organization_id, approval_id, administrator_name, work_email, issued_at, expires_at)
          VALUES (firm.id, approved.id, approved.administrator_name, approved.work_email,
            issued, issued + make_interval(mins => firm.invitation_minutes))
          RETURNING id INTO invitation_id;
        END IF;
        IF invitation_id IS NOT NULL THEN
          organization_id := firm.id;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        -- Roll back the complete mutation before recording a sanitized failure.
        outcome := 'failed';
        organization_id := NULL;
        invitation_id := NULL;
        cancelled := NULL;
      END;
    END IF;
  END IF;

  -- Receipt failure must abort the mutation too.
  INSERT INTO firm_access.events
    (login_oid, actor_id, operator_email, approval_id, organization_id, invitation_id,
     cancelled_invitation_id, lifetime_minutes, outcome)
  VALUES (caller, actor.actor_id, actor.verified_email, request_id, organization_id,
    invitation_id, cancelled, firm.invitation_minutes, outcome);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION firm_access.provision(uuid) FROM PUBLIC;
COMMIT;
