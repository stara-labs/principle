SELECT firm, member, label, actor_role, display_name, work_email
FROM firm_access.own_profile($1, $2, $3);
