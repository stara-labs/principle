SELECT firm, reference, email, expires_at, delivery
FROM firm_access.pending_staff($1);
