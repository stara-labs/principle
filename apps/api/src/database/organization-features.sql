SELECT firm, member, label, actor_role, invitations, profiles, management
FROM firm_access.organization_features($1, $2);
