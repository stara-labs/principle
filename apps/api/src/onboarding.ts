import type { Pool } from 'pg';
import { resolveFeatures, type FeatureSettings } from './features.ts';
import { invitationRoutes, type Invitations } from './invitations.ts';
import { activationRoutes, initialActivation, memberRoutes, type ActivationEvent } from './initial-activation.ts';
import { managedAccounts } from './managed-identity.ts';
import { organization, organizationRoutes, type OrganizationEvent } from './organization.ts';
import { createApiServer } from './server.ts';

type Candidate = {
  features?: FeatureSettings;
  origin: string;
  project: string;
  browserKey: string;
  accessToken: () => Promise<string>;
  verifier: Pool;
  home: Pool;
  staff?: Omit<Invitations, 'origin' | 'memberEntry'>;
  webRoot: string;
  signal: (event: ActivationEvent | OrganizationEvent) => void;
};

function requireSeparatePools(pools: Pool[]) {
  if (pools.some(pool => typeof pool?.query !== 'function') || new Set(pools).size !== pools.length) {
    throw new Error('Separate database pools required');
  }
}

// Only a protected host can construct this application. Resolve one immutable
// rollout before accepting a request, independently of ordinary API startup.
function onboarding(candidate: Candidate) {
  const features = resolveFeatures(candidate.features);
  const { webRoot, origin, verifier, home, staff, signal, project, browserKey, accessToken } = candidate;
  if (!features.organization) return createApiServer(undefined, webRoot);
  if (![project, browserKey, webRoot].every(value => typeof value === 'string' && value.trim()) ||
      typeof accessToken !== 'function' || typeof signal !== 'function') {
    throw new Error('Onboarding configuration unavailable');
  }
  requireSeparatePools([verifier, home]);
  const account = managedAccounts(project, accessToken);
  const activate = initialActivation(origin, verifier, account, signal, browserKey, project, features.memberEntry);
  const homeHandler = organization(origin, home, signal, features);
  const routes = [activationRoutes(activate), organizationRoutes(homeHandler)];
  if (features.memberEntry) routes.push(memberRoutes(activate, homeHandler));
  if (features.staffInvitations) {
    if (typeof staff?.send !== 'function') throw new Error('Invitation delivery unavailable');
    requireSeparatePools([verifier, home, staff.issuer, staff.observer]);
    routes.push(invitationRoutes({ ...staff, origin, memberEntry: features.memberEntry }, features.staffInvitations));
  }
  return createApiServer(undefined, webRoot, routes);
}

export { onboarding };
