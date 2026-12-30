import type { Pool } from 'pg';
import { resolveFeatures, type FeatureSettings } from './features.ts';
import { invitationRoutes, type Invitations } from './invitations.ts';
import { activationRoutes, initialActivation, memberRoutes, type ActivationEvent } from './initial-activation.ts';
import { managedAccounts, type AccessTokenSource } from './managed-identity.ts';
import { memberLifecycle, type Lifecycle, type LifecycleEvent } from './memberships.ts';
import { organization, organizationRoutes, type OrganizationEvent } from './organization.ts';
import { createApiServer } from './server.ts';

type Candidate = {
  features?: FeatureSettings;
  origin: string;
  project: string;
  browserKey: string;
  accessToken: AccessTokenSource;
  permittedTenants?: readonly string[];
  verifier: Pool;
  home: Pool;
  staff?: Omit<Invitations, 'origin' | 'memberEntry' | 'endIfCutOff'>;
  memberLifecycle?: Lifecycle;
  webRoot: string;
  signal: (event: ActivationEvent | OrganizationEvent | LifecycleEvent) => void;
};

function requireSeparatePools(pools: Pool[]) {
  if (pools.some(pool => typeof pool?.query !== 'function') || new Set(pools).size !== pools.length) {
    throw new Error('Separate database pools required');
  }
}

function requireIdentity({ project, browserKey, webRoot, accessToken, signal }: Candidate) {
  if (![project, browserKey, webRoot].every(value => typeof value === 'string' && value.trim()) ||
      typeof accessToken !== 'function' || typeof signal !== 'function') {
    throw new Error('Onboarding configuration unavailable');
  }
}

function requireLifecycle(config?: Lifecycle): asserts config is Lifecycle {
  if (config?.notify !== 'protected-staging-sink' && typeof config?.notify !== 'function') {
    throw new Error('Membership notification unavailable');
  }
}

// Only a protected host can construct this application. Resolve one immutable
// rollout before accepting a request, independently of ordinary API startup.
function onboardingRoutes(candidate: Candidate) {
  const features = resolveFeatures(candidate.features);
  const { origin, verifier, home, staff, signal, project, browserKey, accessToken } = candidate;
  if (!features.organization) return [];
  requireIdentity(candidate);
  const pools = [verifier, home];
  requireSeparatePools(pools);
  const account = managedAccounts(project, accessToken, candidate.permittedTenants);
  const activate = initialActivation(origin, verifier, account, signal, browserKey, project, features.memberEntry);
  // Suspending existing memberships does not require a staff entry
  // rollout or invitation delivery. Each enabled adapter gets its own login.
  let lifecycle;
  if (features.membershipManagement) {
    const config = candidate.memberLifecycle;
    requireLifecycle(config);
    pools.push(config.manager, config.noticeObserver);
    requireSeparatePools(pools);
    lifecycle = memberLifecycle(config, features.membershipManagement, origin, project, account, signal);
  }
  const endIfCutOff = lifecycle?.endIfCutOff;
  const homeHandler = organization(origin, home, signal, features, endIfCutOff);
  const routes = [activationRoutes(activate), organizationRoutes(homeHandler)];
  if (lifecycle) routes.push(lifecycle.register);
  if (features.memberEntry) routes.push(memberRoutes(activate, homeHandler));
  if (features.staffInvitations) {
    if (typeof staff?.send !== 'function') throw new Error('Invitation delivery unavailable');
    requireSeparatePools([...pools, staff.issuer, staff.observer]);
    routes.push(invitationRoutes({ ...staff, origin, endIfCutOff, memberEntry: features.memberEntry }, features.staffInvitations));
  }
  return routes;
}

function onboarding(candidate: Candidate) {
  return createApiServer(undefined, candidate.webRoot, onboardingRoutes(candidate));
}

export { onboarding, onboardingRoutes };
