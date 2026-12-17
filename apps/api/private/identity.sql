-- Pending private migration after firm-access.sql. No runtime grants or tenant data.
BEGIN;
CREATE TABLE firm_access.identity_tenants (
  organization_id uuid PRIMARY KEY REFERENCES firm_access.organizations,
  project text COLLATE "C" NOT NULL CHECK (project ~ '^[a-z][a-z0-9-]{4,28}[a-z0-9]$'),
  tenant text COLLATE "C" NOT NULL CHECK (tenant ~ '^[A-Za-z0-9-]+$'),
  UNIQUE (project, tenant)
);

CREATE FUNCTION firm_access.initial_context(firm uuid, invitation uuid)
RETURNS TABLE (organization_id uuid, invitation_id uuid, approval_id uuid, project text, tenant text, work_email text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.id, i.id, a.id, t.project, t.tenant, i.work_email
  FROM firm_access.organizations o
  JOIN firm_access.identity_tenants t ON t.organization_id = o.id
  JOIN firm_access.invitations i ON i.organization_id = o.id
  JOIN firm_access.approvals a ON a.id = i.approval_id AND a.partner_id = o.partner_id
  WHERE o.id = firm AND o.active AND i.id = invitation AND i.consumed_at IS NULL AND i.cancelled_at IS NULL
    AND i.issued_at <= statement_timestamp() AND i.expires_at > statement_timestamp()
    AND NOT a.retired AND a.work_email = i.work_email AND a.administrator_name = i.administrator_name
$$;
REVOKE ALL ON FUNCTION firm_access.initial_context(uuid, uuid) FROM PUBLIC;
COMMIT;
