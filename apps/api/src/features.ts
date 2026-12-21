import { identifier } from './database/identifier.ts';

// The protected host supplies one deployment's settings. Nothing in an HTTP
// request, the public listener or a browser bundle can select a rollout.
type Rollout = false | 'all' | readonly string[];
type FeatureSettings = Readonly<{
  organization?: boolean;
  managed?: boolean;
  staffInvitations?: Rollout;
  memberEntry?: Rollout;
  membershipManagement?: Rollout;
}>;

type FirmEntitlement = Readonly<{
  scope: 'all' | readonly string[];
  includes: (firm: string) => boolean;
}>;
type Features = Readonly<{
  organization: boolean;
  managed: boolean;
  staffInvitations?: FirmEntitlement;
  memberEntry?: FirmEntitlement;
  membershipManagement?: FirmEntitlement;
}>;

function firmEntitlement(value: Rollout | undefined, feature: string): FirmEntitlement | undefined {
  if (value === undefined || value === false) return;
  if (value === 'all') return Object.freeze({ scope: 'all', includes: identifier });
  if (!Array.isArray(value) || !value.length) throw new Error('Invalid ' + feature + ' rollout');
  const firms = new Set<string>();
  for (const firm of value) {
    if (!identifier(firm)) throw new Error('Invalid ' + feature + ' firm');
    firms.add(firm);
  }
  return Object.freeze({
    scope: Object.freeze([...firms]),
    includes: (firm: string) => firms.has(firm),
  });
}

function validateSettings(settings: FeatureSettings) {
  if (!settings || typeof settings !== 'object' || Object.getPrototypeOf(settings) !== Object.prototype ||
      Object.keys(settings).some(key => !['organization', 'managed', 'staffInvitations', 'memberEntry', 'membershipManagement'].includes(key))) {
    throw new Error('Invalid feature settings');
  }
  if (settings.organization !== undefined && typeof settings.organization !== 'boolean') {
    throw new Error('Invalid organization rollout');
  }
  if (settings.managed !== undefined && typeof settings.managed !== 'boolean') {
    throw new Error('Invalid managed rollout');
  }
}

function resolveFeatures(settings: FeatureSettings = {}): Features {
  validateSettings(settings);
  const organization = settings.organization === true;
  const managed = settings.managed === true;
  if (managed && !organization) throw new Error('Managed features require organization entry');
  const staffInvitations = firmEntitlement(settings.staffInvitations, 'invitation');
  const memberEntry = firmEntitlement(settings.memberEntry, 'member entry');
  const membershipManagement = firmEntitlement(settings.membershipManagement, 'membership management');
  if (membershipManagement && !organization) throw new Error('Membership management requires organization entry');
  if (memberEntry && !organization) throw new Error('Member entry requires organization entry');
  if (staffInvitations && !organization) throw new Error('Staff invitations require organization entry');
  return Object.freeze({ organization, managed, staffInvitations, memberEntry, membershipManagement });
}

// Member-aware functions require an explicit scope, including for an all-firm rollout.
function rolloutFirms(rollout: FirmEntitlement) {
  return rollout.scope === 'all' ? ['all'] : rollout.scope;
}

type FirmFeatures = Readonly<{
  memberEntry: boolean;
  membershipManagement: boolean;
  staffInvitations: boolean;
}>;

// Use only the scope returned by the authorized organization entry. This
// describes available controls. It cannot authorize a subsequent operation.
function entryCapabilities(features: Features, entry: { firm: string; role: string }, current?: FirmFeatures) {
  function available(name: keyof FirmFeatures) {
    return features[name]?.includes(entry.firm) === true && (!features.managed || current?.[name] === true);
  }
  return {
    viewOwnProfile: (entry.role === 'administrator' || entry.role === 'member') && available('memberEntry'),
    manageMembers: entry.role === 'administrator' && available('membershipManagement'),
    inviteMembers: entry.role === 'administrator' && available('staffInvitations'),
  };
}

export { resolveFeatures, entryCapabilities, rolloutFirms };
export type { FeatureSettings, Features, FirmEntitlement, FirmFeatures, Rollout };
