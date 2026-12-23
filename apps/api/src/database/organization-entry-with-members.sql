SELECT firm, member, label, actor_role
FROM firm_access.organization_entry_with_members($1, $2);
