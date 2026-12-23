SELECT reference, expires_at, status, attempt, address, firm, invitation
FROM firm_access.panel_issue($1, $2, $3, $4, $5);
