-- Only for a fresh isolated test cluster after the base role setup.
CREATE ROLE principle_access_owner NOLOGIN;
CREATE ROLE principle_audit_owner NOLOGIN;
CREATE ROLE principle_staff_issuer LOGIN;
CREATE ROLE principle_staff_observer LOGIN;
CREATE ROLE principle_staff_sender LOGIN;
GRANT CREATE ON DATABASE principle_staging TO principle_access_owner, principle_audit_owner;
GRANT principle_access_owner, principle_audit_owner TO principle_staging_migrator WITH INHERIT FALSE, SET TRUE;
