import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationBuilder } from 'node-pg-migrate';
import type { Pool, PoolClient } from 'pg';
import { featureProfileAbsent, featureProfileValid } from './feature-profile.ts';
import { restorationProfileMatches } from './restoration-profile.ts';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const manifest = [
  ['001-synthetic-records', '321f767d7b05f89247cf4a4a8267abb64dc08e6c0cab7477fda8045d9e6aab55'],
  ['002-readiness-bridge', '4d1a8d4bd3d7af201eb6589053654533dd2a733defd83d7d69f575ee309e05b8'],
  ['003-staff-invitations', '1995a7679cebe2b4ef130edb7c6f2e85d4993ed53ddfeed8547d57cd7f9b1ec8'],
  ['004-initial-delivery', 'e47cdaa994bfb706495a58f445f0d60d7655bf3bbfc878c8fc3e3cc2563f03e6'],
  ['005-initial-confirmation', 'c0504c39bedb6df90a339684e2f886fdd096c50a25402e99f6a920d6785c2108'],
  ['006-organization-entry', 'f560e6c2b66d2d2bfa9d423adba793edf7fe2bad13bf6eedf4de3a1348162d60'],
  ['007-return', '5351809023c1066dc34d86280be1622b83837d3089ea2f338da787f2592f1073'],
  ['008-invitation-rollout', '2b9bb75320b696f1c95111f0a0ee6114e3f0ba5c6de248995b0cd1c8bcdec4b2'],
  ['009-members', '042bb425470a0329a973e85a9c1aa51539781964c275a1ab3f5b63eca2b516c1'],
  ['010-membership-lifecycle', '2e76b84b6fed931e9d4baae02dc8b854fc949acd694303c094318611c0cc93e0'],
  ['011-firm-features', '5c55c7419507c4d24510f54230880de890ab206797a2fbde431bfeb2f56848d1'],
  ['012-firm-restoration', '14de56363b10fdaa1bbd5bc391d0ab4e0a2f0ed0696332c040a028be05847f70'],
] as const;

function requireState(valid: boolean) {
  if (!valid) throw new Error('Unexpected migration state');
}

// The shared service/job image carries only 001 and 002. Only the tools
// target and source checkout include the complete opt-in third migration.
const fragments = [
  'firm-access', 'identity', 'activation', 'request-guard', 'staff-issue',
  'audit', 'activation-audit', 'staff-issue-audit', 'retention',
];

async function staffSql(folder: string) {
  const entries = await readdir(folder, { withFileTypes: true });
  const names = new Set(['install.sql', ...fragments.map(part => part + '.sql')]);
  requireState(entries.length === names.size && entries.every(file => file.isFile() && names.has(file.name)));
  let source = await readFile(join(folder, 'install.sql'), 'utf8');
  const includes = [...source.matchAll(/^-- include ([a-z-]+)$/gm)];
  requireState(includes.length === fragments.length &&
    includes.every(([, part], index) => part === fragments[index]));
  // Read only the fixed set in parallel. Assembly and checksum verification stay ordered.
  const parts = await Promise.all(fragments.map(part => readFile(join(folder, part + '.sql'), 'utf8')));
  for (const [index, [directive]] of includes.entries()) {
    const sql = parts[index];
    // The direct SQL exercises use the outer transaction. Only its body
    // belongs in the runner's transaction. Reject extra statements outside it.
    const body = sql.match(/^-- [^\n]*\nBEGIN;\n([\s\S]*\n)COMMIT;\n$/);
    if (!body) throw new Error('Invalid migration fragment');
    source = source.replace(directive, () => body[1]);
  }
  return Buffer.from(source);
}

async function migrationSource(stem: string, files: Dirent[]) {
  if (stem === '003-staff-invitations') {
    const path = join(directory, stem);
    requireState(files.some(file => file.name === stem && file.isDirectory()));
    return { path, bytes: await staffSql(path) };
  }
  const filename = stem + '.sql';
  const path = join(directory, filename);
  requireState(files.some(file => file.name === filename && file.isFile()));
  return { path, bytes: await readFile(path) };
}

async function loadSql() {
  const files = await readdir(directory, { withFileTypes: true });
  requireState(files.length === 2 || files.length === manifest.length);
  return Promise.all(manifest.slice(0, files.length).map(async ([stem, digest]) => {
    const { path, bytes } = await migrationSource(stem, files);
    requireState(createHash('sha256').update(bytes).digest('hex') === digest);
    const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const name = stem + '-' + digest;
    // Use the verified bytes, never a second file read. Our outer transaction
    // covers both the legacy lock and the runner's bookkeeping.
    return { id: name + '.sql', filePaths: [path], actions: {
      up(pgm: MigrationBuilder) {
        pgm.noTransaction();
        pgm.sql(sql);
      },
    } };
  }));
}

// The dedicated staging database has separate principals. Local Compose
// intentionally uses one owner and has no staging role contract.
async function verifyAccess(client: PoolClient, tracked: boolean) {
  const { rows: [context] } = await client.query(`
    SELECT current_database() = 'principle_staging' AS staging,
      current_user = 'principle_staging_migrator' AND current_user = session_user AS migrator`);
  if (!context.staging) return;
  requireState(context.migrator);
  const role = 'principle_staging_runtime';
  const { rows: [access] } = await client.query(`
    SELECT has_database_privilege($1::name, current_database(), 'CONNECT')
      AND has_schema_privilege($1::name, 'public', 'USAGE')
      AND NOT has_schema_privilege($1::name, 'public', 'CREATE')
      AND bool_and(has_table_privilege($1::name, t, 'SELECT')
        AND NOT has_table_privilege($1::name, t,
          'SELECT WITH GRANT OPTION, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        AND NOT has_any_column_privilege($1::name, t,
          'SELECT WITH GRANT OPTION, INSERT, UPDATE, REFERENCES')) AS valid
    FROM (VALUES ('public.schema_migrations'), ('public.synthetic_records')) tables(t)`, [role]);
  requireState(access.valid);
  if (tracked) {
    const { rows: [history] } = await client.query(`
      SELECT NOT has_any_column_privilege($1::name, 'public.migration_history',
          'SELECT, INSERT, UPDATE, REFERENCES')
        AND NOT has_table_privilege($1::name, 'public.migration_history', 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
        AND NOT has_sequence_privilege($1::name, 'public.migration_history_id_seq', 'USAGE, SELECT, UPDATE')
        AS private`, [role]);
    requireState(history.private);
  }
}

function expectedTables(tracked: boolean) {
  const records = ['synthetic_records', ['key:text:', 'label:text:'], ['PRIMARY KEY (key)']];
  if (!tracked) {
    return [
      ['schema_migrations', ['version:integer:'], ['PRIMARY KEY (version)']],
      records,
    ];
  }
  return [
    ['migration_history', ['id:integer:a','name:text:','run_on:timestamp without time zone:'], ['PRIMARY KEY (id)']],
    ['schema_migrations', ['version:integer:'], ['CHECK ((version = 1))', 'PRIMARY KEY (version)']],
    records,
  ];
}

// Check the dedicated public schema before allowing the library to create
// or repair anything. The legacy runner has no checksums, so an integer
// version alone cannot authorize adoption.
async function inspect(client: PoolClient) {
  const { rows } = await client.query(`
    SELECT c.relname, c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relowner = current_user::regrole AND NOT c.relrowsecurity
      AND NOT c.relhasrules AND NOT c.relispartition
      AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid)
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE c.oid IN (inhrelid, inhparent))
      AND (SELECT count(*) FROM pg_index WHERE indrelid = c.oid) = 1
      AND EXISTS (SELECT FROM pg_index WHERE indrelid = c.oid AND indisprimary AND indisvalid)
      AS ordinary,
      ARRAY(SELECT a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attidentity::text
        FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0
          AND a.attnotnull AND NOT a.attisdropped AND NOT a.atthasdef AND a.attgenerated = ''
          AND a.attcollation IN (0, 'pg_catalog.default'::regcollation) ORDER BY a.attnum) AS columns,
      c.relnatts,
      ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = c.oid ORDER BY contype) AS constraints
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind NOT IN ('i','S')
    ORDER BY c.relname COLLATE "C"`);
  const sequences = await client.query(`SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'S'`);
  const tracked = rows.length === 3;
  requireState(tracked
    ? sequences.rowCount === 1 && sequences.rows[0].relname === 'migration_history_id_seq'
    : sequences.rowCount === 0);
  if (!rows.length) return 'empty';
  const expected = expectedTables(tracked);
  requireState(rows.length === expected.length && rows.every((row, i) =>
    row.ordinary && row.relnatts === row.columns.length &&
    JSON.stringify([row.relname, row.columns, row.constraints]) === JSON.stringify(expected[i])));
  await verifyAccess(client, tracked);
  const versions = await client.query('SELECT version FROM public.schema_migrations');
  requireState(versions.rowCount === 1 && versions.rows[0].version === 1);
  return tracked ? 'tracked' : 'legacy';
}

async function checkHistory(client: PoolClient, expected?: number) {
  const { rows } = await client.query(`SELECT id, name, isfinite(run_on) AND id > 0 AND
      NOT EXISTS (SELECT FROM aclexplode(coalesce(relacl, acldefault('r', relowner)))
        WHERE grantee <> relowner) AS valid
    FROM public.migration_history CROSS JOIN pg_class
    WHERE oid = 'public.migration_history'::regclass ORDER BY run_on, id`);
  // 001 and 002 always commit together. Future upgrades may start from a
  // shorter, verified prefix and must end at the exact packaged head.
  requireState(rows.length >= 2 && rows.length <= manifest.length);
  requireState(expected === undefined || rows.length === expected);
  requireState(rows.every((row, i) => row.valid && row.name === manifest[i].join('-')
    && (i === 0 || row.id > rows[i - 1].id)));
  return rows.length;
}

// Check effective privileges after installation and on every later migration.
// The deployment login never creates identities or grants role membership.
async function verifyInvitationSchema(client: PoolClient) {
  const { rows: [schema] } = await client.query(`
    WITH expected(ns, owner_name, names) AS (VALUES
      ('firm_access','principle_access_owner', ARRAY['identities','memberships','sessions','operators',
        'approvals','organizations','invitations','events','identity_tenants','staff_invitations','staff_actions']),
      ('protected_audit','principle_audit_owner',ARRAY['events','diagnostics','custodians','case_targets',
        'purges','staff_issuance','staff_failures'])
    )
    SELECT NOT EXISTS (
      SELECT FROM expected e CROSS JOIN LATERAL unnest(e.names) AS t(name)
      WHERE NOT EXISTS (
        SELECT FROM pg_namespace n JOIN pg_class c ON n.oid = c.relnamespace
        WHERE n.nspname = e.ns AND n.nspowner = to_regrole(e.owner_name)
          AND c.relname = t.name AND c.relowner = n.nspowner AND c.relkind = 'r'
      )
    ) AND (SELECT count(*) = 2 FROM pg_index i
      WHERE i.indisvalid AND i.indisunique AND i.indisready AND (
        pg_get_indexdef(i.indexrelid) =
          'CREATE UNIQUE INDEX pending_staff_address ON firm_access.staff_invitations USING btree (organization_id, work_email) WHERE (retired_at IS NULL)'
        OR pg_get_indexdef(i.indexrelid) =
          'CREATE UNIQUE INDEX one_unresolved_send ON firm_access.staff_actions USING btree (invitation_id) WHERE (delivery = ''unknown''::text)'
      )) AS valid`);
  requireState(schema.valid);
}

async function verifyInvitationRoles(client: PoolClient, members: boolean) {
  // PostgreSQL 17 gives a non-superuser creator ADMIN on each new login.
  // Match all three incoming edges to the catalog owner of this staging DB.
  // A staff principal must still have no memberships of its own.
  const { rows: [roles] } = await client.query(`
    WITH principals AS (
      SELECT * FROM pg_roles WHERE rolname IN ('principle_access_owner','principle_audit_owner',
        'principle_staff_issuer','principle_staff_sender','principle_staff_observer')
    ), staging_owner AS (
      SELECT o.oid, current_setting('server_version_num')::int BETWEEN 170000 AND 179999
        AND o.rolcanlogin AND o.rolcreaterole AND NOT o.rolreplication AND NOT o.rolbypassrls
        AND o.rolname NOT IN (current_user, session_user, 'principle_staging_runtime')
        AND o.rolname !~ '^principle_staging_operator_'
        AND NOT EXISTS (SELECT FROM pg_auth_members a WHERE a.roleid = o.oid) AS eligible
      FROM pg_database d JOIN pg_roles o ON o.oid = d.datdba
      WHERE d.datname = current_database() AND d.datname = 'principle_staging' AND NOT o.rolsuper
    )
    SELECT count(*) = 5 AND bool_and(
      NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND rolcanlogin = (rolname LIKE 'principle_staff_%')
      AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid)
      AND (NOT rolcanlogin OR (
        CASE WHEN EXISTS (SELECT FROM staging_owner) THEN (
          SELECT count(*) = 1 AND bool_and(o.eligible AND m.member = o.oid
            AND m.grantor = (SELECT relowner FROM pg_class WHERE oid = 'pg_auth_members'::regclass)
            AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)
          FROM pg_auth_members m CROSS JOIN staging_owner o WHERE m.roleid = r.oid
        ) ELSE NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid = r.oid) END
        AND has_schema_privilege(r.oid,'firm_access','USAGE')
        AND NOT has_schema_privilege(r.oid,'firm_access','CREATE')
        AND NOT has_schema_privilege(r.oid,'protected_audit','USAGE, CREATE')
        AND NOT EXISTS (
          SELECT FROM pg_class t WHERE t.relnamespace IN ('firm_access'::regnamespace,'protected_audit'::regnamespace)
            AND t.relkind IN ('r','v','p') AND
              (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
              OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')))
        AND (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
          WHERE p.pronamespace = 'firm_access'::regnamespace AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
          IS NOT DISTINCT FROM CASE r.rolname
            WHEN 'principle_staff_issuer' THEN CASE WHEN $1::boolean
              THEN ARRAY['pending_staff','staff_action','staff_delivery'] ELSE ARRAY['pending_staff','staff_action'] END
            WHEN 'principle_staff_sender' THEN ARRAY['accept_staff_handoff']
            WHEN 'principle_staff_observer' THEN ARRAY['finish_staff_send','reconcile_staff_send'] END
      ))
    ) AS valid FROM principals r`, [members]);
  requireState(roles.valid);
}

// PostgreSQL 17 deparses these definitions with the runner's pg_catalog
// search path. A same-named check, unscoped FK or disabled trigger must fail
// both the upgrade postcondition and a later release using the same ledger.
async function verifyMemberIntegrity(client: PoolClient) {
  const { rows: [state] } = await client.query(`
    WITH expected(rel, name, definition) AS (VALUES
      ('memberships','membership_origin',
        $$CHECK ((num_nonnulls(invitation_id, staff_invitation_id) = 1))$$),
      ('memberships','membership_role',
        $$CHECK ((role = ANY (ARRAY['administrator'::text, 'member'::text])))$$),
      ('memberships','removed_inactive',
        $$CHECK (((removed_at IS NULL) OR ((NOT active) AND isfinite(removed_at))))$$),
      ('memberships','staff_name',
        $$CHECK (((staff_invitation_id IS NULL) OR ((display_name IS NOT NULL) AND ((length(display_name) >= 1) AND (length(display_name) <= 128)) AND (display_name = btrim(display_name)) AND (display_name !~ '[[:cntrl:]]'::text))))$$),
      ('staff_invitations','staff_invitations_role_check',
        $$CHECK ((role = 'member'::text))$$),
      ('staff_invitations','staff_acceptance_window',
        $$CHECK (((accepted_at IS NULL) OR ((retired_at IS NOT NULL) AND (retired_at = accepted_at) AND (accepted_at >= issued_at) AND (accepted_at < expires_at))))$$),
      ('memberships','staff_origin',
        'FOREIGN KEY (organization_id, staff_invitation_id) REFERENCES firm_access.staff_invitations(organization_id, id)'),
      ('memberships','memberships_organization_id_identity_id_fkey',
        'FOREIGN KEY (organization_id, identity_id) REFERENCES firm_access.identities(organization_id, id)'),
      ('memberships','memberships_organization_id_invitation_id_fkey',
        'FOREIGN KEY (organization_id, invitation_id) REFERENCES firm_access.invitations(organization_id, id)'),
      ('staff_invitations','staff_invitations_organization_id_issuer_id_fkey',
        'FOREIGN KEY (organization_id, issuer_id) REFERENCES firm_access.memberships(organization_id, id)'),
      ('staff_actions','staff_actions_organization_id_actor_id_fkey',
        'FOREIGN KEY (organization_id, actor_id) REFERENCES firm_access.memberships(organization_id, id)'),
      ('staff_actions','staff_actions_organization_id_invitation_id_fkey',
        'FOREIGN KEY (organization_id, invitation_id) REFERENCES firm_access.staff_invitations(organization_id, id)'),
      ('staff_actions','staff_actions_organization_id_target_id_fkey',
        'FOREIGN KEY (organization_id, target_id) REFERENCES firm_access.staff_invitations(organization_id, id)'),
      ('sessions','sessions_organization_id_membership_id_fkey',
        'FOREIGN KEY (organization_id, membership_id) REFERENCES firm_access.memberships(organization_id, id)')
    ), access_tables AS (
      SELECT oid, relname FROM pg_class WHERE relnamespace='firm_access'::regnamespace AND relkind='r'
    )
    SELECT NOT EXISTS (
      SELECT * FROM expected EXCEPT
      SELECT c.relname, k.conname, pg_get_constraintdef(k.oid)
      FROM access_tables c JOIN pg_constraint k ON k.conrelid=c.oid WHERE k.convalidated
    ) AND (SELECT count(*)=3 FROM access_tables c JOIN pg_trigger t ON t.tgrelid=c.oid
      JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgenabled='O' AND p.pronamespace='firm_access'::regnamespace
        AND p.proowner='principle_access_owner'::regrole
        AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
        AND pg_get_triggerdef(t.oid) IN (
          'CREATE TRIGGER guard_membership BEFORE INSERT OR DELETE OR UPDATE ON firm_access.memberships FOR EACH ROW EXECUTE FUNCTION firm_access.guard_membership()',
          'CREATE TRIGGER invalidate_member AFTER UPDATE OF active ON firm_access.memberships FOR EACH ROW WHEN ((old.active AND (NOT new.active))) EXECUTE FUNCTION firm_access.invalidate_sessions()',
          'CREATE TRIGGER invalidate_firm AFTER UPDATE OF active ON firm_access.organizations FOR EACH ROW WHEN ((old.active AND (NOT new.active))) EXECUTE FUNCTION firm_access.invalidate_sessions()'
        )
    ) AND (SELECT count(*)=4 FROM access_tables c JOIN pg_index i ON i.indrelid=c.oid
      WHERE c.relname='memberships' AND i.indisvalid AND i.indisready AND i.indisunique
        AND pg_get_indexdef(i.indexrelid) IN (
          'CREATE UNIQUE INDEX one_initial_membership ON firm_access.memberships USING btree (organization_id) WHERE (invitation_id IS NOT NULL)',
          'CREATE UNIQUE INDEX memberships_identity_id_key ON firm_access.memberships USING btree (identity_id)',
          'CREATE UNIQUE INDEX memberships_organization_id_id_key ON firm_access.memberships USING btree (organization_id, id)',
          'CREATE UNIQUE INDEX memberships_staff_invitation_id_key ON firm_access.memberships USING btree (staff_invitation_id)'
        )
    ) AS valid`);
  requireState(state.valid);
}

// Pin the version invalidation events and the scoped keys that make a
// confirmation and the corresponding protected receipt single-use.
const lifecycleIntegrity = `
    WITH tables AS (
      SELECT c.oid, n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('firm_access','protected_audit') AND c.relkind='r'
    ), expected(rel, name, definition) AS (VALUES
      ('firm_access.organizations', 'organizations_reauthentication_minutes_check',
        $$CHECK (((reauthentication_minutes >= 1) AND (reauthentication_minutes <= 10)))$$),
      ('firm_access.sessions', 'membership_cutoff',
        $$CHECK (((NOT membership_ended) OR (revoked_at IS NOT NULL)))$$),
      ('firm_access.membership_actions', 'membership_actions_target_role_check',
        $$CHECK ((target_role = ANY (ARRAY['administrator'::text, 'member'::text])))$$),
      ('firm_access.membership_actions', 'membership_actions_operation_check',
        $$CHECK ((operation = ANY (ARRAY['suspend'::text, 'reactivate'::text, 'remove'::text])))$$),
      ('firm_access.membership_actions', 'membership_actions_check',
        $$CHECK ((actor_id <> target_id))$$),
      ('firm_access.membership_actions', 'membership_actions_pkey',
        $$PRIMARY KEY (id)$$),
      ('firm_access.membership_actions', 'membership_actions_organization_id_request_id_key',
        $$UNIQUE (organization_id, request_id)$$),
      ('firm_access.membership_actions', 'membership_actions_organization_id_target_id_prior_version_key',
        $$UNIQUE (organization_id, target_id, prior_version)$$),
      ('firm_access.membership_actions', 'membership_actions_organization_id_actor_id_fkey',
        $$FOREIGN KEY (organization_id, actor_id) REFERENCES firm_access.memberships(organization_id, id)$$),
      ('firm_access.membership_actions', 'membership_actions_organization_id_target_id_fkey',
        $$FOREIGN KEY (organization_id, target_id) REFERENCES firm_access.memberships(organization_id, id)$$),
      ('protected_audit.membership_effects', 'membership_effects_pkey',
        $$PRIMARY KEY (receipt_id)$$),
      ('protected_audit.membership_effects', 'membership_effects_receipt_id_fkey',
        $$FOREIGN KEY (receipt_id) REFERENCES protected_audit.events(receipt_id) ON DELETE CASCADE$$),
      ('protected_audit.membership_notices', 'membership_notices_outcome_check',
        $$CHECK ((outcome = ANY (ARRAY['accepted'::text, 'failed'::text, 'unknown'::text])))$$),
      ('protected_audit.membership_notices', 'membership_notices_pkey',
        $$PRIMARY KEY (receipt_id)$$),
      ('protected_audit.membership_notices', 'membership_notices_receipt_id_fkey',
        $$FOREIGN KEY (receipt_id) REFERENCES protected_audit.membership_effects(receipt_id) ON DELETE CASCADE$$)
    )
    SELECT NOT EXISTS (
      SELECT * FROM expected EXCEPT
      SELECT t.rel, c.conname, pg_get_constraintdef(c.oid)
        FROM pg_constraint c JOIN tables t ON t.oid=c.conrelid LEFT JOIN pg_index i ON i.indexrelid=c.conindid
        WHERE c.convalidated AND (c.conindid=0 OR i.indisvalid AND i.indisready)
    ) AND (SELECT count(*)=2 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgenabled='O' AND p.pronamespace='firm_access'::regnamespace AND p.proname='refresh_access_version'
        AND pg_get_triggerdef(t.oid) IN (
          'CREATE TRIGGER refresh_member_version BEFORE UPDATE OF active, removed_at, role, display_name ON firm_access.memberships FOR EACH ROW EXECUTE FUNCTION firm_access.refresh_access_version()',
          'CREATE TRIGGER refresh_address_version AFTER UPDATE OF verified_email ON firm_access.identities FOR EACH ROW WHEN ((old.verified_email IS DISTINCT FROM new.verified_email)) EXECUTE FUNCTION firm_access.refresh_access_version()'
        )
    ) AND EXISTS (
      SELECT FROM pg_index JOIN tables t ON t.oid=indrelid WHERE t.rel='protected_audit.membership_effects'
        AND indisvalid AND indisready AND indisunique AND pg_get_indexdef(indexrelid)=
          'CREATE UNIQUE INDEX one_required_membership_notice ON protected_audit.membership_effects USING btree (action_id) WHERE notification_required'
    ) AND (SELECT count(*)=4 FROM pg_attribute a JOIN tables t ON a.attrelid=t.oid
      WHERE a.attnotnull AND NOT a.attisdropped AND (t.rel,a.attname) IN (
        ('firm_access.organizations','reauthentication_minutes'),
        ('firm_access.memberships','access_version'),
        ('firm_access.sessions','membership_ended'),
        ('firm_access.membership_actions','prior_version')
      )
    ) AS valid`;

// Match the installed catalog to its ledger before applying any new SQL.
// Reuse these selectors for the stricter ownership and grant checks after upgrade.
const entryFunctions = `SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname,p.proname) IN (('firm_access','organization_entry'),('firm_access','end_session'),
      ('protected_audit','record_entry'))`;

const returnFunctions = `SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname,p.proname) IN (('firm_access','sign_in'),('protected_audit','record_return'))`;

const rolloutFunctions = `SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname = 'firm_access' AND (p.proname, oidvectortypes(p.proargtypes)) IN (
    ('pending_staff_for_session', 'bytea, text, text'),
    ('pending_staff', 'bytea, text, text, uuid[]'))`;

const membershipFunctions = `SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='firm_access' AND p.proname IN ('member_included','staff_context','accept_staff','own_profile',
      'organization_entry_with_members','rotate_session','sign_in_with_members','staff_delivery')
      OR (n.nspname='protected_audit' AND p.proname='record_staff_acceptance'))`;

const lifecycleFunctions = `SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='firm_access' AND p.proname IN
        ('member_directory','membership_ended','change_membership','refresh_access_version','fresh_membership_proof','retire_member_offers')
      OR n.nspname='protected_audit' AND p.proname IN ('record_membership','observe_membership_notice'))`;

async function verifyInstalledObjects(client: PoolClient, installed: number) {
  const schemas = await client.query(`SELECT FROM pg_namespace
    WHERE nspname IN ('firm_access','protected_audit')`);
  requireState(schemas.rowCount === (installed >= 3 ? 2 : 0));
  const onboarding = await client.query(`SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE (n.nspname, c.relname) IN (('firm_access','operator_sessions'), ('firm_access','initial_checks'), ('firm_access','initial_handoffs'),
      ('protected_audit','initial_delivery'))`);
  requireState(onboarding.rowCount === (installed >= 4 ? 4 : 0));
  const label = await client.query(`SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'firm_access' AND p.proname = 'initial_label'`);
  requireState(label.rowCount === (installed >= 5 ? 1 : 0));
  requireState((await client.query(entryFunctions)).rowCount === (installed >= 6 ? 3 : 0));
  requireState((await client.query(returnFunctions)).rowCount === (installed >= 7 ? 2 : 0));
  requireState((await client.query(rolloutFunctions)).rowCount === (installed >= 8 ? 2 : 0));
  requireState((await client.query(membershipFunctions)).rowCount === (installed >= 9 ? 9 : 0));
  requireState((await client.query(lifecycleFunctions)).rowCount === (installed >= 10 ? 8 : 0));
  requireState(await restorationProfileMatches(client, installed));
  if (installed < 11) requireState(await featureProfileAbsent(client));
}

async function verifyOperatorPanel(client: PoolClient) {
  // The legacy primitive stays owner-only. No deployed role can submit
  // an approval outside the named, session-bound panel path.
  const panel = await client.query(`SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='firm_access' AND p.proname IN ('provision','operator_queue','panel_issue','operator_binding')
        AND p.proowner=n.nspowner AND p.prosecdef AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
        AND (p.proname <> 'provision' OR NOT EXISTS (
          SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee<>p.proowner))`);
  requireState(panel.rowCount === 4);
  const { rows: [check] } = await client.query(`
      SELECT count(*) = 4 AND bool_and(c.relowner = n.nspowner AND c.relkind = 'r'
        AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner)))
          WHERE grantee <> c.relowner AND grantee <> 'principle_audit_owner'::regrole)) AS valid
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE (n.nspname, c.relname) IN (('firm_access','operator_sessions'), ('firm_access','initial_checks'), ('firm_access','initial_handoffs'),
        ('protected_audit','initial_delivery'))`);
  requireState(check.valid);
}

async function verifyInvitationReads(client: PoolClient) {
  // Renaming the prior read preserves its ACL. Reject any unexpected direct
  // grantee on either function, including grants outside the staff roles.
  const reads = await client.query(rolloutFunctions + ` AND p.proowner=n.nspowner AND p.prosecdef
    AND has_function_privilege('principle_staff_issuer',p.oid,'EXECUTE') = (p.proname='pending_staff')
    AND NOT EXISTS (
      SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
      WHERE grantee <> p.proowner AND (
        p.proname <> 'pending_staff' OR grantee <> 'principle_staff_issuer'::regrole OR is_grantable
      ))`);
  requireState(reads.rowCount === 2);
}

async function verifyLifecycleAccess(client: PoolClient) {
  const functions = await client.query(lifecycleFunctions + ` AND p.proowner=n.nspowner AND p.prosecdef
      AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
      AND (p.proname NOT IN ('member_directory','change_membership')
        OR (p.pronargdefaults=0 AND p.proargtypes[p.pronargs-1]='text[]'::regtype))
      AND (p.proname NOT IN ('refresh_access_version','record_membership','fresh_membership_proof','retire_member_offers') OR NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner)))
          WHERE grantee<>p.proowner AND (p.proname<>'record_membership' OR grantee<>'principle_access_owner'::regrole)))`);
  requireState(functions.rowCount === 8);
  const { rows: [integrity] } = await client.query(lifecycleIntegrity);
  requireState(integrity.valid);
  const privateTables = await client.query(`
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE (n.nspname,c.relname) IN (('firm_access','membership_actions'),
        ('protected_audit','membership_effects'),('protected_audit','membership_notices'))
      AND c.relkind='r' AND c.relowner=n.nspowner
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) WHERE grantee<>c.relowner)
      AND NOT EXISTS (SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl)
        WHERE a.attrelid=c.oid AND grantee<>c.relowner)`);
  requireState(privateTables.rowCount === 3);
}

async function verifyMigratedObjects(client: PoolClient, version: number) {
  if (version >= 3) {
    await verifyInvitationSchema(client);
    await verifyInvitationRoles(client, version >= 9);
  }
  if (version >= 12) requireState(await restorationProfileMatches(client, version));
  if (version >= 11) requireState(await featureProfileValid(client));
  if (version >= 10) await verifyLifecycleAccess(client);
  if (version >= 9) {
    const functions = await client.query(membershipFunctions + ` AND p.proowner=n.nspowner
      AND p.prosecdef = (p.proname <> 'member_included')
      AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
      AND (p.proname NOT IN ('staff_context','accept_staff','own_profile','organization_entry_with_members','sign_in_with_members')
        OR (p.pronargdefaults=0 AND p.proisstrict AND p.proargtypes[p.pronargs-1]='text[]'::regtype))
      AND (p.proname NOT IN ('rotate_session','member_included','staff_delivery','record_staff_acceptance') OR NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee<>p.proowner
          AND (is_grantable OR NOT (
            (p.proname='staff_delivery' AND grantee='principle_staff_issuer'::regrole) OR
            (p.proname='record_staff_acceptance' AND grantee='principle_access_owner'::regrole)
          ))))`);
    requireState(functions.rowCount === 9);
    await verifyMemberIntegrity(client);
  }
  if (version >= 8) await verifyInvitationReads(client);
  if (version >= 7) {
    const functions = await client.query(returnFunctions + ` AND p.proowner=n.nspowner
      AND p.prosecdef AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')`);
    requireState(functions.rowCount === 2);
  }
  if (version >= 6) {
    const entry = await client.query(entryFunctions + ` AND p.proowner=n.nspowner
      AND p.prosecdef AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')`);
    requireState(entry.rowCount === 3);
  }
  if (version >= 5) {
    const label = await client.query(`SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'firm_access' AND p.proname = 'initial_label' AND p.proowner = n.nspowner
        AND p.prosecdef AND NOT has_function_privilege(0::oid, p.oid, 'EXECUTE')`);
    requireState(label.rowCount === 1);
    const guard = await client.query(`SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE n.nspname='firm_access' AND c.relname='invitations' AND t.tgenabled='O'
        AND t.tgname='guard_initial_delivery' AND p.proname=t.tgname AND p.pronamespace=n.oid
        AND p.proowner=n.nspowner AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')`);
    requireState(guard.rowCount === 1);
  }
  if (version >= 4) await verifyOperatorPanel(client);
}

// Preserve the original boolean API for the baseline and staff profiles.
const profileVersions = { onboarding: 8, members: 9, lifecycle: 10, features: 11, restoration: 12 } as const;
type Profile = boolean | keyof typeof profileVersions;

function requestedVersion(profile: Profile) {
  if (typeof profile === 'boolean') return profile ? 3 : 2;
  return profileVersions[profile];
}

// All catalog checks and writes share the transaction and advisory lock in migrate().
async function applyMigrations(client: PoolClient, profile: Profile) {
  const [{ runner }, migrations] = await Promise.all([import('node-pg-migrate'), loadSql()]);
  const state = await inspect(client);
  if (state === 'empty') {
    await client.query('CREATE TABLE public.schema_migrations (version integer PRIMARY KEY)');
  }
  const installed = state === 'tracked' ? await checkHistory(client) : 0;
  await verifyInstalledObjects(client, installed);

  // An older request must still verify every installed migration from the package.
  const target = Math.max(requestedVersion(profile), installed);
  requireState(target <= migrations.length);
  if (state !== 'tracked') {
    await client.query(`
      CREATE TABLE public.migration_history (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL, run_on timestamp NOT NULL
      );
      DO $$
      BEGIN
        IF to_regrole('principle_staging_runtime') IS NOT NULL THEN
          REVOKE ALL ON public.migration_history FROM principle_staging_runtime;
        END IF;
      END $$;`);
  }

  const options = {
    dbClient: client, dir: directory, direction: 'up' as const,
    migrationsSchema: 'public', migrationsTable: 'migration_history',
    migrationLoaderStrategies: [{ extensions: ['.sql'], loader: async () => migrations.slice(0, target) }],
    noLock: true, singleTransaction: false, checkOrder: true, log: () => {},
  };
  if (state === 'legacy') await runner({ ...options, fake: true, count: 1 });
  await runner(options);
  if (state === 'empty') await client.query('INSERT INTO public.schema_migrations VALUES (1)');
  requireState(await inspect(client) === 'tracked');
  await checkHistory(client, target);
  await verifyMigratedObjects(client, target);
}

async function migrate(pool: Pool, profile: Profile = false) {
  const client = await pool.connect();
  let discard = true;
  let connectionError: Error | undefined;
  const onClientError = (error: Error) => {
    connectionError ??= error;
  };
  client.on('error', onClientError);
  try {
    await client.query('BEGIN');
    try {
      // Serialize migration runners, including before the version table exists.
      await client.query('SELECT pg_advisory_xact_lock(1409017, 1)');
      await client.query('SET LOCAL search_path = pg_catalog');
      await applyMigrations(client, profile);
      await client.query('COMMIT');
      if (connectionError) throw connectionError;
      discard = false;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
        discard = false;
      } catch {
        // Keep the original error and remove the connection with uncertain state.
      }
      throw error;
    }
  } finally {
    client.off('error', onClientError);
    client.release(discard || connectionError !== undefined);
  }
}

export { migrate };
