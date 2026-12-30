BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE principle_access_owner;

-- Check an approved pair without granting the verifier a directory read.
CREATE FUNCTION firm_access.customer_binding(firm uuid, expected_project text, expected_tenant text)
RETURNS boolean
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT current_database() = 'principle_staging'
    AND session_user = 'principle_staging_customer_verifier'
    AND EXISTS (
      SELECT FROM firm_access.identity_tenants t
      WHERE t.organization_id = firm AND t.project = expected_project AND t.tenant = expected_tenant
    )
$$;
REVOKE ALL ON FUNCTION firm_access.customer_binding(uuid,text,text) FROM PUBLIC;
COMMIT;
