-- Only the disposable owner can inspect these synthetic write markers.
BEGIN;
SET LOCAL ROLE principle_access_owner;
CREATE TABLE firm_access.fixture_issuers (firm uuid NOT NULL, actor uuid NOT NULL);

CREATE FUNCTION firm_access.fixture_issue_probe(digest bytea, firm uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO firm_access.fixture_issuers (firm, actor)
    SELECT organization_id, membership_id FROM firm_access.staff_invitation_actor(digest, firm)
    RETURNING true
$$;
REVOKE ALL ON FUNCTION firm_access.fixture_issue_probe(bytea, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.fixture_issue_probe(bytea, uuid) TO request_reader;
COMMIT;
