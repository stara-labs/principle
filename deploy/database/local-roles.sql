-- Compose only, on an empty isolated cluster. No remote credentials or access.
CREATE ROLE principle_access_owner NOLOGIN;
CREATE ROLE principle_audit_owner NOLOGIN;
CREATE ROLE principle_staff_issuer LOGIN PASSWORD NULL;
CREATE ROLE principle_staff_observer LOGIN PASSWORD NULL;
CREATE ROLE principle_staff_sender LOGIN PASSWORD NULL;
