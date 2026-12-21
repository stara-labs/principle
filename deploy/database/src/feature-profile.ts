import type { PoolClient } from 'pg';

// Both a fresh install and an older tools request must agree with the ledger.
// Inspect the catalog only. The migration login cannot read protected data.
const tables = `SELECT c.oid, c.relkind, c.relowner, c.relname, c.relacl, n.nspowner
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE (n.nspname='firm_access' AND c.relname IN ('feature_releases','feature_operators','firm_features'))
      OR (n.nspname='protected_audit' AND c.relname='feature_events')`;

async function featureTablesValid(client: PoolClient) {
  const { rows: [state] } = await client.query(`
    WITH private_tables AS (${tables}), expected(rel, definition) AS (VALUES
      ('feature_releases', 'PRIMARY KEY (feature)'),
      ('feature_releases', $$CHECK ((feature = ANY (ARRAY['staffInvitations'::text, 'memberEntry'::text, 'membershipManagement'::text])))$$),
      ('feature_operators', 'PRIMARY KEY (actor_id, organization_id)'),
      ('feature_operators', 'FOREIGN KEY (actor_id) REFERENCES firm_access.operators(actor_id) ON DELETE CASCADE'),
      ('feature_operators', 'FOREIGN KEY (organization_id) REFERENCES firm_access.organizations(id)'),
      ('firm_features', 'PRIMARY KEY (organization_id, feature)'),
      ('firm_features', 'FOREIGN KEY (organization_id) REFERENCES firm_access.organizations(id)'),
      ('firm_features', 'FOREIGN KEY (feature) REFERENCES firm_access.feature_releases(feature)'),
      ('feature_events', 'PRIMARY KEY (receipt_id)'),
      ('feature_events', 'FOREIGN KEY (organization_id) REFERENCES firm_access.organizations(id)'),
      ('feature_events', $$CHECK ((feature = ANY (ARRAY['staffInvitations'::text, 'memberEntry'::text, 'membershipManagement'::text])))$$),
      ('feature_events', $$CHECK ((reason = ANY (ARRAY['approved_rollout'::text, 'support_request'::text, 'incident_response'::text])))$$),
      ('feature_events', $$CHECK ((outcome = ANY (ARRAY['changed'::text, 'denied'::text])))$$),
      ('feature_events', $$CHECK (((outcome = 'changed'::text) = (previous_enabled <> enabled)))$$)
    )
    SELECT count(*)=4 AND bool_and(t.relkind='r' AND t.relowner=t.nspowner
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) WHERE grantee<>t.relowner)
      AND NOT EXISTS (SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl)
        WHERE a.attrelid=t.oid AND grantee<>t.relowner)
      AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0
        AND (a.attisdropped OR NOT a.attnotnull)))
    AND NOT EXISTS (
      SELECT * FROM expected EXCEPT
      SELECT c.relname,pg_get_constraintdef(k.oid) FROM private_tables c JOIN pg_constraint k ON k.conrelid=c.oid
        LEFT JOIN pg_index i ON i.indexrelid=k.conindid
        WHERE k.convalidated AND (k.conindid=0 OR i.indisvalid AND i.indisready)
    ) AS valid FROM private_tables t`);
  return state.valid === true;
}

// No runtime grant is required at install. After separate provisioning, a
// panel or home reader must already hold its respective entry permission.
const routines = `WITH expected(ns, routine, args, definer, reader) AS (VALUES
    ('firm_access','panel_features','bytea',true,'operator_binding'),
    ('firm_access','panel_set_feature','bytea, uuid, text, boolean, uuid, text',true,'operator_binding'),
    ('firm_access','feature_session','bytea',false,NULL),
    ('firm_access','assigned_firms','uuid, uuid',false,NULL),
    ('firm_access','feature_enabled','uuid, text',false,NULL),
    ('firm_access','included_feature','uuid, text[], text',false,NULL),
    ('firm_access','organization_features','bytea, text[]',true,'organization_entry_with_members'),
    ('protected_audit','record_feature','uuid, uuid, text, boolean, boolean, text, text',true,NULL)
  ), installed AS (
    SELECT p.oid, p.proowner, p.prosecdef, p.proargtypes, p.proconfig, p.pronargdefaults,
        p.proname, p.proacl, p.pronamespace, n.nspowner, e.args, e.definer, e.reader
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      JOIN expected e ON n.nspname=e.ns AND p.proname=e.routine
  )`;

async function featureRoutinesValid(client: PoolClient) {
  const { rows: [state] } = await client.query(`${routines}
    SELECT count(*)=(SELECT count(*) FROM expected)
      AND bool_and(p.proowner=p.nspowner AND p.prosecdef=p.definer AND oidvectortypes(p.proargtypes)=p.args
        AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp'] AND p.pronargdefaults=0
        AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
        AND (p.proname<>'record_feature' OR has_function_privilege('principle_access_owner',p.oid,'EXECUTE'))
        AND NOT EXISTS (
          SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee<>p.proowner AND (a.is_grantable OR NOT (
              (p.proname='record_feature' AND a.grantee='principle_access_owner'::regrole)
              OR EXISTS (SELECT FROM pg_proc entry WHERE entry.pronamespace=p.pronamespace
                AND entry.proname=p.reader AND has_function_privilege(a.grantee,entry.oid,'EXECUTE'))
            ))
        )) AS valid FROM installed p`);
  return state.valid === true;
}

async function featureProfileValid(client: PoolClient) {
  return await featureTablesValid(client) && await featureRoutinesValid(client);
}

async function featureProfileAbsent(client: PoolClient) {
  const { rows: [state] } = await client.query(`${routines}
    SELECT NOT EXISTS (${tables}) AND NOT EXISTS (SELECT FROM installed) AS clean`);
  return state.clean === true;
}

export { featureProfileAbsent, featureProfileValid };
