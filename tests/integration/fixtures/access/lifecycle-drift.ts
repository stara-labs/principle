// Apply exactly one deviation to the disposable schema, then restore its
// original definition before validating the next migration invariant.
const driftCases = [
  ['disabled version check',
    'ALTER TABLE firm_access.memberships DISABLE TRIGGER refresh_member_version',
    'ALTER TABLE firm_access.memberships ENABLE TRIGGER refresh_member_version'],
  ['partial version invalidation',
    `DROP TRIGGER refresh_member_version ON firm_access.memberships;
     CREATE TRIGGER refresh_member_version BEFORE UPDATE OF active ON firm_access.memberships
       FOR EACH ROW EXECUTE FUNCTION firm_access.refresh_access_version()`,
    `DROP TRIGGER refresh_member_version ON firm_access.memberships;
     CREATE TRIGGER refresh_member_version BEFORE UPDATE OF active, removed_at, role, display_name ON firm_access.memberships
       FOR EACH ROW EXECUTE FUNCTION firm_access.refresh_access_version()`],
  ['wrong address trigger',
    `DROP TRIGGER refresh_address_version ON firm_access.identities;
     CREATE TRIGGER refresh_address_version AFTER UPDATE OF verified_email ON firm_access.identities
       FOR EACH ROW EXECUTE FUNCTION firm_access.refresh_access_version()`,
    `DROP TRIGGER refresh_address_version ON firm_access.identities;
     CREATE TRIGGER refresh_address_version AFTER UPDATE OF verified_email ON firm_access.identities
       FOR EACH ROW WHEN (OLD.verified_email IS DISTINCT FROM NEW.verified_email)
       EXECUTE FUNCTION firm_access.refresh_access_version()`],
  ['unscoped target',
    `ALTER TABLE firm_access.membership_actions DROP CONSTRAINT membership_actions_organization_id_target_id_fkey,
     ADD CONSTRAINT membership_actions_organization_id_target_id_fkey FOREIGN KEY (target_id) REFERENCES firm_access.memberships(id)`,
    `ALTER TABLE firm_access.membership_actions DROP CONSTRAINT membership_actions_organization_id_target_id_fkey,
     ADD FOREIGN KEY (organization_id,target_id) REFERENCES firm_access.memberships(organization_id,id)`],
  ['missing replay protection',
    'ALTER TABLE firm_access.membership_actions DROP CONSTRAINT membership_actions_organization_id_request_id_key',
    'ALTER TABLE firm_access.membership_actions ADD UNIQUE (organization_id,request_id)'],
  ['missing confirmation uniqueness',
    'ALTER TABLE firm_access.membership_actions DROP CONSTRAINT membership_actions_organization_id_target_id_prior_version_key',
    'ALTER TABLE firm_access.membership_actions ADD UNIQUE (organization_id,target_id,prior_version)'],
  ['relaxed freshness',
    `ALTER TABLE firm_access.organizations DROP CONSTRAINT organizations_reauthentication_minutes_check,
     ADD CHECK (reauthentication_minutes BETWEEN 1 AND 60)`,
    `ALTER TABLE firm_access.organizations DROP CONSTRAINT organizations_reauthentication_minutes_check,
     ADD CHECK (reauthentication_minutes BETWEEN 1 AND 10)`],
  ['relaxed cutoff',
    `ALTER TABLE firm_access.sessions DROP CONSTRAINT membership_cutoff,
     ADD CONSTRAINT membership_cutoff CHECK (membership_ended IS NOT NULL)`,
    `ALTER TABLE firm_access.sessions DROP CONSTRAINT membership_cutoff,
     ADD CONSTRAINT membership_cutoff CHECK (NOT membership_ended OR revoked_at IS NOT NULL)`],
  ['missing notice uniqueness', 'DROP INDEX protected_audit.one_required_membership_notice',
    'CREATE UNIQUE INDEX one_required_membership_notice ON protected_audit.membership_effects (action_id) WHERE notification_required'],
] as const;

export { driftCases };
