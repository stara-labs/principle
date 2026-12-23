SELECT organization_id, membership_id
FROM firm_access.request_context($1, $2, $3);
