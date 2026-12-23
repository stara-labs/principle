SELECT remaining_ms, deadline
FROM firm_access.session_time($1, $2);
