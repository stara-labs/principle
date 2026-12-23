SELECT organization_id, invitation_id, approval_id, project, tenant, work_email
FROM firm_access.initial_context($1, $2);
