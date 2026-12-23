SELECT reference, expires_at, delivery, dispatch, address, correlation
FROM firm_access.staff_action($1, $2, $3, $4, $5, $6);
