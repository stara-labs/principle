CREATE TABLE firm_access.fixture_clock (instant timestamptz);
INSERT INTO firm_access.fixture_clock VALUES (NULL);
GRANT SELECT ON firm_access.fixture_clock TO principle_access_owner;
