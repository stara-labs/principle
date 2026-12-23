import type { Pool } from 'pg';

type Feature = 'staffInvitations' | 'memberEntry' | 'membershipManagement';

// Only the verified disposable database owner sets these prerequisites.
// The operator suite deletes its setup choices before exercising the panel.
async function enableTestFeatures(db: Pool, firm: string, features: Feature[]) {
  await db.query('UPDATE firm_access.feature_releases SET released=true WHERE feature=ANY($1)', [features]);
  await db.query(`INSERT INTO firm_access.firm_features (organization_id, feature, enabled)
    SELECT $1, feature, true FROM firm_access.feature_releases WHERE feature=ANY($2)`, [firm, features]);
}

export { enableTestFeatures };
