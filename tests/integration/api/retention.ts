import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

function retentionScenario(db: pg.Pool, client: pg.PoolClient) {
  const [firm, other, actor, releaseActor, first, second, core, detail, old, young, exact, foreign] =
    Array.from({ length: 12 }, () => randomUUID());
  const query = (sql: string) => client.query(sql);
  const as = async (role: string, sql: string) => {
    await query('SET SESSION AUTHORIZATION ' + role);
    try {
      await query(sql);
    } finally {
      await query('RESET SESSION AUTHORIZATION');
    }
  };
  const purge = (org = firm) => `SELECT protected_audit.purge('${org}')`;
  const hold = (id: string, tier: string, action = 'hold', ref = first) =>
    `SELECT protected_audit.change_hold('${firm}', '${ref}', '${id}', '${tier}', '${action}')`;
  const denied = (role: string, sql: string) => assert.rejects(as(role, sql), { code: '42501' });
  const remaining = async (events: string[], diagnostics: string[]) => {
    for (const [table, expected] of [['events', events], ['diagnostics', diagnostics]] as const) {
      const result = await query(`SELECT receipt_id FROM protected_audit.${table}
        WHERE organization_id IN ('${firm}', '${other}')`);
      assert.deepEqual(result.rows.map(row => row.receipt_id).sort(), [...expected].sort());
    }
  };
  return { db, query, as, denied, purge, hold, remaining, firm, other, actor, releaseActor,
    first, second, core, detail, old, young, exact, foreign };
}

type Scenario = ReturnType<typeof retentionScenario>;

async function seedReceipts(scenario: Scenario) {
  const { query, firm, other, actor, releaseActor, first, second, core, detail, old, foreign } = scenario;
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/retention.sql', import.meta.url), 'utf8');
  await query(`
    SET ROLE audit_owner;
    ${migration}
    RESET ROLE;
    CREATE ROLE keeper LOGIN;
    CREATE ROLE releaser LOGIN;
    GRANT USAGE ON SCHEMA protected_audit TO keeper, releaser;
    GRANT EXECUTE ON FUNCTION protected_audit.change_hold(uuid,uuid,uuid,text,text),
      protected_audit.purge(uuid) TO keeper, releaser;
    INSERT INTO firm_access.organizations (id, partner_id)
      VALUES ('${firm}', gen_random_uuid()), ('${other}', gen_random_uuid());
    INSERT INTO protected_audit.custodians VALUES
      ('${firm}', 'keeper'::regrole, 'keeper', '${actor}', true),
      ('${firm}', 'releaser'::regrole, 'releaser', '${releaseActor}', false);
    INSERT INTO protected_audit.case_targets
      (organization_id, case_id, basis, receipt_id, tier, hold_actor, release_actor, hold_before) VALUES
      ('${firm}', '${first}', 'incident', '${core}', 'core', '${actor}', '${releaseActor}', now() + interval '1 hour'),
      ('${firm}', '${second}', 'legal', '${core}', 'core', '${actor}', '${releaseActor}', now() + interval '1 hour'),
      ('${firm}', '${first}', 'incident', '${detail}', 'supplementary', '${actor}', '${releaseActor}', now() + interval '1 hour'),
      ('${firm}', '${first}', 'incident', '${foreign}', 'core', '${actor}', '${releaseActor}', now() + interval '1 hour'),
      ('${firm}', '${first}', 'incident', '${old}', 'core', '${actor}', '${releaseActor}', now());
    INSERT INTO protected_audit.events
      (receipt_id, occurred_at, organization_id, invitation_id, actor_id, verified_email, outcome)
      SELECT id::uuid, now() - interval '3 years', org::uuid, gen_random_uuid(),
        gen_random_uuid(), 'historic@work.example', 'created'
      FROM (VALUES ('${core}','${firm}'), ('${detail}','${firm}'), ('${old}','${firm}'),
        ('${foreign}','${other}')) AS seed(id, org);
    INSERT INTO protected_audit.diagnostics (receipt_id, elapsed_ms)
      SELECT receipt_id, 10 FROM protected_audit.events WHERE organization_id IN ('${firm}', '${other}');
  `);
}

async function checkAccessAndHolds(scenario: Scenario) {
  const { db, query, as, denied, hold, purge, remaining, core, second, detail, other, old, foreign } = scenario;
  for (const role of ['keeper', 'firm_admin']) {
    for (const table of ['events', 'diagnostics', 'staff_issuance', 'staff_failures', 'custodians', 'case_targets', 'purges']) {
      await denied(role, 'SELECT * FROM protected_audit.' + table);
      await denied(role, 'DELETE FROM protected_audit.' + table);
      await denied(role, 'INSERT INTO protected_audit.' + table + ' DEFAULT VALUES');
      await denied(role, 'TRUNCATE protected_audit.' + table);
    }
    await denied(role, 'UPDATE protected_audit.case_targets SET released_at = now()');
  }
  await denied('firm_admin', purge());
  await denied('firm_admin', hold(core, 'core'));
  await denied('releaser', purge());
  await denied('keeper', purge(other));
  await denied('keeper', hold(foreign, 'core'));
  await denied('keeper', hold(core, 'supplementary'));
  await denied('keeper', hold(old, 'core'));
  await query('BEGIN');
  await as('keeper', hold(core, 'core'));
  const contender = await db.connect();
  try {
    await contender.query("SET SESSION AUTHORIZATION keeper; SET lock_timeout = '200ms'");
    await assert.rejects(contender.query(purge()), { code: '55P03' });
  } finally {
    contender.release(true);
    await query('COMMIT');
  }
  await as('keeper', hold(core, 'core', 'hold', second));
  await as('keeper', hold(detail, 'supplementary'));
  await denied('keeper', hold(core, 'core', 'release'));
  await as('releaser', hold(core, 'core', 'release'));
  await denied('releaser', hold(core, 'core', 'release'));

  await query('ALTER TABLE protected_audit.purges ADD CONSTRAINT fault CHECK (false)');
  await assert.rejects(as('keeper', purge()), { message: 'audit purge failed' });
  await remaining([core, detail, old, foreign], [core, detail, old, foreign]);
  await query('ALTER TABLE protected_audit.purges DROP CONSTRAINT fault');
}

async function checkLeapBoundaries(t: TestContext, { query }: Scenario) {
  // Calendar subtraction is not the inverse of a forward anniversary.
  await query("SET TIME ZONE 'UTC'");
  const anniversary = await query(`
    SELECT occurred_at + interval '2 years' <= cutoff AS due
    FROM (VALUES
      (1, timestamptz '2024-02-29 12:00Z', timestamptz '2026-02-28 11:59:59.999999Z'),
      (2, timestamptz '2024-02-29 12:00Z', timestamptz '2026-02-28 12:00Z'),
      (3, timestamptz '2026-02-28 12:00:00.000001Z', timestamptz '2028-02-29 12:00Z'),
      (4, timestamptz '2026-03-01 00:00Z', timestamptz '2028-02-29 12:00Z')
    ) cases(n, occurred_at, cutoff) ORDER BY n
  `);
  assert.equal(anniversary.rows.length, 4, 'retention / all boundaries returned');
  for (const [i, [label, due]] of [
    ['before leap anniversary', false], ['at leap anniversary', true],
    ['past February deadline', true], ['before March deadline', false],
  ].entries()) {
    await t.test('retention / ' + label, () => assert.equal(anniversary.rows[i].due, due));
  }
}

async function checkPurgeAndRelease(scenario: Scenario) {
  const { query, purge, hold, as, denied, remaining, firm, actor, core, detail, old, young, exact, second, foreign } = scenario;
  // Share statement time with the real purge. Check the forward deadline
  // before using a one-microsecond offset across a leap-day discontinuity.
  const recent = randomUUID();
  await query(`
    INSERT INTO protected_audit.events
      (receipt_id, occurred_at, organization_id, invitation_id, actor_id, verified_email, outcome)
      SELECT id::uuid, statement_timestamp() - age, '${firm}', gen_random_uuid(),
        gen_random_uuid(), 'historic@work.example', 'created'
      FROM (VALUES ('${old}', interval '2 years'),
        ('${young}', CASE WHEN statement_timestamp() - interval '2 years -1 microsecond'
            + interval '2 years' > statement_timestamp()
          THEN interval '2 years -1 microsecond' ELSE interval '2 years -2 days' END),
        ('${exact}', interval '90 days'), ('${recent}', interval '90 days -1 microsecond')) seed(id, age)
      ON CONFLICT (receipt_id) DO UPDATE SET occurred_at = excluded.occurred_at;
    INSERT INTO protected_audit.diagnostics (receipt_id, elapsed_ms) VALUES ('${exact}', 1), ('${recent}', 2);
    SET TIME ZONE 'America/Chicago';
    SET SESSION AUTHORIZATION keeper;
    ${purge()};
    RESET SESSION AUTHORIZATION;
  `);
  await remaining([foreign, core, young, exact, recent], [foreign, detail, recent]);
  assert.deepEqual((await query('SELECT actor_id, core_deleted, supplementary_deleted FROM protected_audit.purges')).rows,
    [{ actor_id: actor, core_deleted: '2', supplementary_deleted: '3' }]);
  await as('releaser', hold(core, 'core', 'release', second));
  await as('releaser', hold(detail, 'supplementary', 'release'));
  // Advance the two remaining boundary samples by four UTC days explicitly.
  // Leave held evidence untouched so release still tests original age.
  await query(`
    SET TIME ZONE 'UTC';
    UPDATE protected_audit.events SET occurred_at = occurred_at - interval '4 days'
      WHERE receipt_id IN ('${young}', '${recent}');
    UPDATE protected_audit.diagnostics SET occurred_at = occurred_at - interval '4 days'
      WHERE receipt_id = '${recent}';
  `);
  await as('keeper', purge());
  await remaining([foreign, exact, recent], [foreign]);
  await denied('keeper', hold(core, 'core'));
  assert.equal((await query('SELECT FROM protected_audit.case_targets WHERE released_at IS NOT NULL')).rowCount, 3);
}

async function checkStaffReceipts({ query, first, actor, releaseActor, purge, as }: Scenario) {
  // Exercise the actual staff producer's receipts, with an older unknown
  // and separately held confirmation. Time travel only in this fixture.
  const [{ organization_id: org, receipt_id: confirmation, unknown_receipt_id: unknown }] =
    (await query("SELECT * FROM protected_audit.staff_issuance WHERE outcome = 'confirmed_sent' LIMIT 1")).rows;
  const [{ receipt_id: failure }] = (await query(`SELECT receipt_id FROM protected_audit.staff_failures
    WHERE organization_id = '${org}' LIMIT 1`)).rows;
  await query(`
    INSERT INTO protected_audit.custodians VALUES
      ('${org}', 'keeper'::regrole, 'keeper', '${actor}', true),
      ('${org}', 'releaser'::regrole, 'releaser', '${releaseActor}', false);
    INSERT INTO protected_audit.case_targets
      (organization_id, case_id, basis, receipt_id, tier, hold_actor, release_actor, hold_before) VALUES
      ('${org}', '${first}', 'incident', '${confirmation}', 'core', '${actor}', '${releaseActor}', now() + interval '1 hour'),
      ('${org}', '${first}', 'incident', '${failure}', 'core', '${actor}', '${releaseActor}', now() + interval '1 hour');
    UPDATE protected_audit.staff_issuance SET occurred_at = now() - interval '3 years'
      WHERE receipt_id IN ('${confirmation}', '${unknown}');
    UPDATE protected_audit.staff_failures SET occurred_at = now() - interval '2 years' WHERE receipt_id = '${failure}';
  `);
  const change = (action: string, role: string) => as(role, [confirmation, failure].map(id =>
    `SELECT protected_audit.change_hold('${org}', '${first}', '${id}', 'core', '${action}')`).join(';'));
  const staff = async () => (await query(`SELECT receipt_id FROM protected_audit.staff_issuance
    WHERE receipt_id IN ('${confirmation}', '${unknown}') AND verified_email IS NOT NULL
    UNION ALL SELECT receipt_id FROM protected_audit.staff_failures WHERE receipt_id = '${failure}'`)).rows;
  await change('hold', 'keeper');
  await as('keeper', purge(org));
  assert.deepEqual((await staff()).map(row => row.receipt_id).sort(), [confirmation, failure].sort());
  await change('release', 'releaser');
  await as('keeper', purge(org));
  assert.deepEqual(await staff(), []);
  assert.deepEqual((await query(`SELECT core_deleted FROM protected_audit.purges
    WHERE organization_id = '${org}' ORDER BY core_deleted`)).rows, [{ core_deleted: '1' }, { core_deleted: '2' }]);
}

async function checkRetention(t: TestContext, db: pg.Pool) {
  const client = await db.connect();
  try {
    const scenario = retentionScenario(db, client);
    await seedReceipts(scenario);
    await checkAccessAndHolds(scenario);
    await checkLeapBoundaries(t, scenario);
    await checkPurgeAndRelease(scenario);
    await checkStaffReceipts(scenario);
  } finally {
    client.release(true);
  }
}

export { checkRetention };
