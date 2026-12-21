import { identifier } from './database/identifier.ts';

// The protected host supplies one deployment's settings. Nothing in an HTTP
// request, the public listener or a browser bundle can select a rollout.
type FeatureSettings = Readonly<{
  organization?: boolean;
  staffInvitations?: false | 'all' | readonly string[];
}>;

type FirmEntitlement = Readonly<{
  scope: 'all' | readonly string[];
  includes: (firm: string) => boolean;
}>;
type Features = Readonly<{
  organization: boolean;
  staffInvitations?: FirmEntitlement;
}>;

function invitationEntitlement(value: FeatureSettings['staffInvitations']): FirmEntitlement | undefined {
  if (value === undefined || value === false) return;
  if (value === 'all') return Object.freeze({ scope: 'all', includes: identifier });
  if (!Array.isArray(value) || !value.length) throw new Error('Invalid invitation rollout');
  const firms = new Set<string>();
  for (const firm of value) {
    if (!identifier(firm)) throw new Error('Invalid invitation firm');
    firms.add(firm);
  }
  return Object.freeze({
    scope: Object.freeze([...firms]),
    includes: (firm: string) => firms.has(firm),
  });
}

function resolveFeatures(settings: FeatureSettings = {}): Features {
  if (!settings || typeof settings !== 'object' || Object.getPrototypeOf(settings) !== Object.prototype ||
      Object.keys(settings).some(key => key !== 'organization' && key !== 'staffInvitations')) {
    throw new Error('Invalid feature settings');
  }
  if (settings.organization !== undefined && typeof settings.organization !== 'boolean') {
    throw new Error('Invalid organization rollout');
  }
  const organization = settings.organization === true;
  const staffInvitations = invitationEntitlement(settings.staffInvitations);
  if (staffInvitations && !organization) throw new Error('Staff invitations require organization entry');
  return Object.freeze({ organization, staffInvitations });
}

// Use only the scope returned by the authorized organization entry. This
// describes available controls. It cannot authorize a subsequent operation.
function entryCapabilities(features: Features, entry: { firm: string; role: string }) {
  return {
    inviteMembers: entry.role === 'administrator' && features.staffInvitations?.includes(entry.firm) === true,
  };
}

export { resolveFeatures, entryCapabilities };
export type { FeatureSettings, Features, FirmEntitlement };
