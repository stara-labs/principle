-- Optional second step after provision.sql, under the same non-login owner.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'principle_synthetic' THEN
    RAISE EXCEPTION 'Expected the disposable synthetic provisioning database';
  END IF;
END
$$;

ALTER TABLE provisioning.organizations ADD COLUMN invitation_minutes integer
  NOT NULL DEFAULT 10 CHECK (invitation_minutes BETWEEN 5 AND 60);

CREATE TABLE provisioning.invitation_permissions (
  login_oid oid REFERENCES provisioning.operators ON DELETE CASCADE,
  action text COLLATE "C" CHECK (action IN ('issue', 'cancel')),
  PRIMARY KEY (login_oid, action)
);

-- Every row is an offer of the initial Organization Administrator role only.
CREATE TABLE provisioning.first_admin_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES provisioning.organizations,
  replaces uuid REFERENCES provisioning.first_admin_invitations,
  recipient text COLLATE "C" NOT NULL CHECK (recipient IN ('alex.lee@firm.example', 'sam.chen@firm.example')),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  UNIQUE NULLS NOT DISTINCT (organization_id, replaces)
);
CREATE UNIQUE INDEX one_open_first_admin ON provisioning.first_admin_invitations (organization_id)
  WHERE cancelled_at IS NULL;

CREATE TABLE provisioning.test_delivery (
  invitation_id uuid PRIMARY KEY REFERENCES provisioning.first_admin_invitations,
  recipient text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE provisioning.invitation_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  login_oid oid NOT NULL,
  actor_id uuid,
  organization_id uuid REFERENCES provisioning.organizations,
  invitation_id uuid REFERENCES provisioning.first_admin_invitations,
  reason text NOT NULL DEFAULT 'synthetic-onboarding',
  source text NOT NULL DEFAULT 'operator.sql',
  action text NOT NULL CHECK (action IN ('issue', 'cancel', 'delivery', 'invalid')),
  outcome text NOT NULL CHECK (outcome IN ('issued', 'replayed', 'expired', 'cancelled', 'denied', 'captured', 'failed'))
);

CREATE FUNCTION provisioning.first_admin(operation text, target uuid, address text, prior uuid)
RETURNS TABLE (outcome text, invitation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  caller constant oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
  actor uuid;
  firm uuid;
  minutes integer;
  offer provisioning.first_admin_invitations%ROWTYPE;
  started timestamptz;
  delivery text;
BEGIN
  outcome := 'denied';
  SELECT actor_id INTO actor FROM provisioning.operators WHERE login_oid = caller FOR SHARE;
  PERFORM 1 FROM provisioning.invitation_permissions p
    WHERE p.login_oid = caller AND p.action = operation FOR SHARE;
  IF actor IS NOT NULL AND FOUND THEN
    -- Serialize both actions, including the first attempt when no offer exists.
    SELECT id, invitation_minutes INTO firm, minutes FROM provisioning.organizations
      WHERE id = target FOR UPDATE;
    IF FOUND AND operation = 'cancel' AND address IS NULL THEN
      UPDATE provisioning.first_admin_invitations SET cancelled_at = clock_timestamp()
        WHERE organization_id = firm AND id = prior AND cancelled_at IS NULL
        RETURNING id INTO invitation_id;
      IF FOUND THEN outcome := 'cancelled'; END IF;
    ELSIF firm IS NOT NULL AND operation = 'issue'
      AND address COLLATE "C" IN ('alex.lee@firm.example', 'sam.chen@firm.example') THEN
      -- The cancelled predecessor is the retry key. NULL names the first issue.
      SELECT * INTO offer FROM provisioning.first_admin_invitations
        WHERE organization_id = firm AND replaces IS NOT DISTINCT FROM prior;
      started := clock_timestamp();
      IF FOUND THEN
        IF offer.cancelled_at IS NULL AND offer.recipient = address THEN
          invitation_id := offer.id;
          outcome := CASE WHEN started >= offer.expires_at THEN 'expired' ELSE 'replayed' END;
        END IF;
      ELSIF prior IS NULL OR EXISTS (
        SELECT 1 FROM provisioning.first_admin_invitations
        WHERE organization_id = firm AND id = prior AND cancelled_at IS NOT NULL
      ) THEN
        INSERT INTO provisioning.first_admin_invitations
          (organization_id, replaces, recipient, issued_at, expires_at)
        VALUES (firm, prior, address, started, started + make_interval(mins => minutes))
        RETURNING id INTO invitation_id;
        outcome := 'issued';
      END IF;
    END IF;
  END IF;

  INSERT INTO provisioning.invitation_events
    (login_oid, actor_id, organization_id, invitation_id, action, outcome)
  VALUES (caller, actor, firm, invitation_id,
    CASE WHEN operation COLLATE "C" IN ('issue', 'cancel') THEN operation ELSE 'invalid' END, outcome);

  IF outcome IN ('issued', 'replayed') THEN
    BEGIN
      INSERT INTO provisioning.test_delivery (invitation_id, recipient) VALUES (invitation_id, address)
        ON CONFLICT DO NOTHING;
      IF FOUND THEN delivery := 'captured'; END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Keep the original offer for a bounded retry, never store raw errors.
      delivery := 'failed';
    END;
    IF delivery IS NOT NULL THEN
      INSERT INTO provisioning.invitation_events
        (login_oid, actor_id, organization_id, invitation_id, action, outcome)
      VALUES (caller, actor, firm, invitation_id, 'delivery', delivery);
      IF delivery = 'failed' THEN outcome := 'delivery_failed';
      ELSIF outcome = 'replayed' THEN outcome := 'delivered';
      END IF;
    END IF;
  END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION provisioning.first_admin(text,uuid,text,uuid) FROM PUBLIC;
COMMIT;
