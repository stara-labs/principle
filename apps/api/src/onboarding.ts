import type { Pool } from 'pg';
import type { Invitations } from './invitations.ts';
import { initialActivation } from './initial-activation.ts';
import { managedAccounts } from './managed-identity.ts';
import { organization } from './organization.ts';
import { createApiServer } from './server.ts';

type Candidate = {
  project: string;
  browserKey: string;
  accessToken: () => Promise<string>;
  verifier: Pool;
  home: Pool;
  staff: Invitations;
  webRoot: string;
  signal: (event: Parameters<Parameters<typeof organization>[2]>[0] |
    Parameters<Parameters<typeof initialActivation>[3]>[0]) => void;
};

// Explicit composition for the protected candidate. Never install on the
// default listener. The configured origin comes from the host, not a header.
function onboarding(candidate: Candidate) {
  const { verifier, home, staff, signal, project, browserKey, accessToken } = candidate;
  if (!browserKey || new Set([verifier, home, staff.issuer, staff.observer]).size !== 4) {
    throw new Error('Onboarding configuration unavailable');
  }
  const account = managedAccounts(project, accessToken);
  return createApiServer(undefined, candidate.webRoot, staff,
    (req, res) => initialActivation(staff.origin, verifier, account, signal, browserKey)(req, res),
    (req, res) => organization(staff.origin, home, signal)(req, res));
}

export { onboarding };
