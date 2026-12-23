SELECT tenant, member, label, email, member_role, standing, version
FROM firm_access.member_directory($1, $2, $3);
