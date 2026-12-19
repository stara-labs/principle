-- Pending after audit.sql and staff-issue-audit.sql, same isolated owner. No grants, jobs or initial data.
BEGIN;

-- Optional bounded detail. Derive firm and time once, then allow the two
-- tiers to expire independently even if only the diagnostic is held.
CREATE TABLE protected_audit.diagnostics (
  receipt_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES firm_access.organizations (id),
  occurred_at timestamptz NOT NULL,
  elapsed_ms integer NOT NULL CHECK (elapsed_ms BETWEEN 0 AND 600000)
);

CREATE FUNCTION protected_audit.bind_diagnostic() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  SELECT organization_id, occurred_at INTO STRICT NEW.organization_id, NEW.occurred_at
    FROM protected_audit.events WHERE receipt_id = NEW.receipt_id FOR SHARE;
  RETURN NEW;
END
$$;
CREATE TRIGGER bind_diagnostic BEFORE INSERT ON protected_audit.diagnostics
  FOR EACH ROW EXECUTE FUNCTION protected_audit.bind_diagnostic();

-- Trusted authority binds individual sessions to stable actors and an
-- exact approved case target. Release requires a separate designation.
CREATE TABLE protected_audit.custodians (
  organization_id uuid NOT NULL REFERENCES firm_access.organizations (id),
  login_oid oid NOT NULL,
  login_name name NOT NULL,
  actor_id uuid NOT NULL,
  can_purge boolean NOT NULL DEFAULT false,
  PRIMARY KEY (organization_id, login_oid),
  UNIQUE (organization_id, actor_id)
);

CREATE TABLE protected_audit.case_targets (
  organization_id uuid NOT NULL REFERENCES firm_access.organizations (id),
  case_id uuid NOT NULL,
  basis text NOT NULL CHECK (basis IN ('incident', 'legal')),
  receipt_id uuid NOT NULL,
  tier text NOT NULL CHECK (tier IN ('core', 'supplementary')),
  hold_actor uuid NOT NULL,
  hold_before timestamptz NOT NULL CHECK (isfinite(hold_before)),
  release_actor uuid,
  held_at timestamptz,
  released_at timestamptz,
  PRIMARY KEY (organization_id, case_id, receipt_id, tier),
  CHECK (released_at IS NULL OR
    (held_at IS NOT NULL AND release_actor IS NOT NULL AND released_at >= held_at))
);

CREATE TABLE protected_audit.purges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES firm_access.organizations (id),
  actor_id uuid NOT NULL,
  cutoff timestamptz NOT NULL,
  core_deleted bigint NOT NULL,
  supplementary_deleted bigint NOT NULL
);

-- Take a common transaction lock before reading evidence or active holds.
-- Later statements must see the previous lock holder's commit.
CREATE FUNCTION protected_audit.authorize_retention(firm uuid, purge boolean)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'retention requires read committed';
  END IF;
  SELECT c.actor_id INTO actor FROM protected_audit.custodians c
    JOIN pg_catalog.pg_roles r ON r.oid = c.login_oid AND r.rolname = c.login_name
    WHERE c.organization_id = firm AND r.rolname = session_user AND (NOT purge OR c.can_purge)
    FOR SHARE OF c;
  IF actor IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  PERFORM pg_advisory_xact_lock(5271, hashtext(firm::text));
  RETURN actor;
END
$$;

CREATE FUNCTION protected_audit.change_hold(firm uuid, case_ref uuid, receipt uuid, evidence text, operation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := protected_audit.authorize_retention(firm, false);
BEGIN
  IF operation = 'hold' THEN
    UPDATE protected_audit.case_targets SET held_at = clock_timestamp()
      WHERE organization_id = firm AND case_id = case_ref AND receipt_id = receipt AND tier = evidence
        AND hold_actor = actor AND held_at IS NULL AND clock_timestamp() < hold_before
        AND ((evidence = 'core' AND EXISTS (SELECT FROM protected_audit.events
                WHERE organization_id = firm AND receipt_id = receipt
              UNION ALL SELECT FROM protected_audit.staff_issuance
                WHERE organization_id = firm AND receipt_id = receipt
              UNION ALL SELECT FROM protected_audit.staff_failures
                WHERE organization_id = firm AND receipt_id = receipt))
          OR (evidence = 'supplementary' AND EXISTS (SELECT FROM protected_audit.diagnostics
                WHERE organization_id = firm AND receipt_id = receipt)));
  ELSIF operation = 'release' THEN
    UPDATE protected_audit.case_targets SET released_at = clock_timestamp()
      WHERE organization_id = firm AND case_id = case_ref AND receipt_id = receipt AND tier = evidence
        AND release_actor = actor AND held_at IS NOT NULL AND released_at IS NULL;
  ELSE
    RAISE insufficient_privilege;
  END IF;
  IF NOT FOUND THEN
    RAISE insufficient_privilege;
  END IF;
END
$$;

CREATE FUNCTION protected_audit.purge(firm uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  actor uuid := protected_audit.authorize_retention(firm, true);
  as_of constant timestamptz := statement_timestamp();
  core_count bigint;
  detail_count bigint;
  removed bigint;
BEGIN
  BEGIN
    DELETE FROM protected_audit.diagnostics d
      WHERE d.organization_id = firm AND d.occurred_at + interval '90 days' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = d.receipt_id AND h.tier = 'supplementary'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS detail_count = ROW_COUNT;

    DELETE FROM protected_audit.events e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS core_count = ROW_COUNT;

    DELETE FROM protected_audit.staff_issuance e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS removed = ROW_COUNT;
    core_count := core_count + removed;

    DELETE FROM protected_audit.staff_failures e
      WHERE e.organization_id = firm AND e.occurred_at + interval '2 years' <= as_of
        AND NOT EXISTS (SELECT FROM protected_audit.case_targets h
          WHERE h.organization_id = firm AND h.receipt_id = e.receipt_id AND h.tier = 'core'
            AND h.held_at IS NOT NULL AND h.released_at IS NULL);
    GET DIAGNOSTICS removed = ROW_COUNT;
    core_count := core_count + removed;

    DELETE FROM protected_audit.case_targets WHERE organization_id = firm
      AND ((held_at IS NULL AND hold_before <= as_of)
        OR released_at + interval '2 years' <= as_of);
    DELETE FROM protected_audit.purges WHERE organization_id = firm AND cutoff + interval '2 years' <= as_of;
    INSERT INTO protected_audit.purges (organization_id, actor_id, cutoff, core_deleted, supplementary_deleted)
      VALUES (firm, actor, as_of, core_count, detail_count);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'audit purge failed';
  END;
END
$$;

REVOKE ALL ON FUNCTION protected_audit.bind_diagnostic(),
  protected_audit.authorize_retention(uuid, boolean),
  protected_audit.change_hold(uuid, uuid, uuid, text, text),
  protected_audit.purge(uuid) FROM PUBLIC;
COMMIT;
