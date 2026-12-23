SELECT remaining_ms, deadline
FROM firm_access.continue_session($1, $2);
