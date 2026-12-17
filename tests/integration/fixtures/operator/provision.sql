-- One-time installation by the dedicated non-login schema owner.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'principle_synthetic' THEN
    RAISE EXCEPTION 'Expected the disposable synthetic provisioning database';
  END IF;
END
$$;

CREATE SCHEMA provisioning;
REVOKE ALL ON SCHEMA provisioning FROM PUBLIC;

CREATE TABLE provisioning.operators (
  login_oid oid PRIMARY KEY,
  actor_id uuid NOT NULL UNIQUE
);

CREATE TABLE provisioning.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key text NOT NULL UNIQUE CHECK (request_key = 'synthetic-firm-01'),
  configuration text NOT NULL CHECK (configuration = 'synthetic-only')
);

CREATE TABLE provisioning.events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  login_oid oid NOT NULL,
  actor_id uuid,
  organization_id uuid REFERENCES provisioning.organizations,
  action text NOT NULL DEFAULT 'organization.provision',
  source text NOT NULL DEFAULT 'operator.sql',
  reason text NOT NULL DEFAULT 'synthetic-onboarding',
  request_key text NOT NULL,
  configuration text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('created', 'replayed', 'denied', 'failed')),
  CHECK ((outcome IN ('created', 'replayed')) = (organization_id IS NOT NULL)),
  CHECK ((outcome = 'denied') = (actor_id IS NULL))
);

CREATE FUNCTION provisioning.provision_synthetic()
RETURNS TABLE (outcome text, organization_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  caller constant oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
  actor uuid;
  target constant text := 'synthetic-firm-01';
  config constant text := 'synthetic-only';
BEGIN
  SELECT actor_id INTO actor FROM provisioning.operators WHERE login_oid = caller FOR SHARE;
  IF NOT FOUND THEN
    outcome := 'denied';
  ELSE
    BEGIN
      INSERT INTO provisioning.organizations (request_key, configuration)
      VALUES (target, config)
      ON CONFLICT (request_key) DO NOTHING RETURNING id INTO organization_id;
      IF FOUND THEN
        outcome := 'created';
      ELSE
        -- A separate statement sees the winning commit under READ COMMITTED.
        SELECT id INTO STRICT organization_id FROM provisioning.organizations
        WHERE request_key = target AND configuration = config;
        outcome := 'replayed';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Roll back this attempt before recording a sanitized failure.
      organization_id := NULL;
      outcome := 'failed';
    END;
  END IF;

  -- Outside the exception block: a failed receipt aborts the entire statement.
  INSERT INTO provisioning.events
    (login_oid, actor_id, organization_id, request_key, configuration, outcome)
  VALUES (caller, actor, organization_id, target, config, outcome);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION provisioning.provision_synthetic() FROM PUBLIC;
COMMIT;
