SELECT organization_id, invitation_id, project, tenant, work_email, label
FROM firm_access.staff_context($1, $2, $3, $4);
