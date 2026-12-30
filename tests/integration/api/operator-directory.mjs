import assert from 'node:assert/strict';
import { digest, execute } from '../../../apps/operator/accounts/workflow.ts';

// Exercise the server clock with an existing MFA session and a delayed read.
// End the ordered journey here because the fixture session must expire.
async function expireDirectory(t, manager, fixture) {
  const { admin, first, services } = fixture;
  const [session] = await manager.context().cookies();
  assert.ok(session,'Require an active session before testing expiry');
  const cookie = digest(session.value);
  const viewer = { ...first, cookie };
  await manager.clock.install();
  await admin.query("UPDATE firm_access.operator_sessions SET expires_at=clock_timestamp()+interval '20 seconds' WHERE digest=$1",[cookie]);
  await manager.reload();
  await manager.getByRole('button',{name:'Invite operator'}).waitFor();
  await manager.clock.fastForward(21000);
  await t.test('directory expires on the remaining server lifetime', async () =>
    assert.equal(await manager.locator('section').count(),0));

  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("UPDATE firm_access.operator_sessions SET expires_at=clock_timestamp()+interval '400 milliseconds' WHERE digest=$1",[cookie]);
    const result = services.change(viewer,{op:'list',recipient:first.email,reason:'system'});
    await client.query('SELECT pg_sleep(0.6)');
    await client.query('COMMIT');
    await t.test('expired manager cannot read the directory after waiting for the session lock',
      async () => assert.equal(await result,null));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

function codeFor(mail) {
  return mail.messages.at(-1).text.split('\n\n')[3];
}

async function verifyLifecycle(t, page, fixture) {
  const { admin, first, services, mail } = fixture;
  const [session] = await page.context().cookies();
  assert.ok(session?.name === '__Host-operator','Require the recent manager session for concurrency checks');
  const viewer = { ...first, cookie: digest(session.value) };
  const recipient = 'additional@example.test';
  const invitation = { op:'invite', reason:'onboarding', name:'New Person', recipient };
  const invite = () => execute(services, viewer, invitation);
  const initial = mail.messages.length;
  await Promise.all([invite(), invite()]);
  await t.test('concurrent invitations dispatch once', () => assert.equal(mail.messages.length, initial + 1));
  const pending = await execute(services,viewer,{op:'list'});
  const account = pending.accounts.find(person => person.email === recipient);
  assert.ok(account?.version, 'Require the committed invitation before racing resends');
  const version = account.version;
  const replace = () => execute(services,viewer,{...invitation, op:'resend', version});
  await Promise.all([replace(),replace()]);
  await t.test('only one replacement wins for the reviewed invitation', () =>
    assert.equal(mail.messages.length,initial + 2));
  await admin.query("UPDATE firm_access.operator_accounts SET deadline=now() WHERE email=$1",[recipient]);
  const expired = await execute(services,{ subject:'accounts.google.com:1234567893',email:recipient },
    {op:'claim',code:codeFor(mail),password:'expired-fixture'});
  await t.test('expired invitation cannot start enrollment', () => assert.equal(expired.status,'unavailable'));
  const denied = await execute(services,viewer,{ op:'suspend', recipient:first.email, reason:'security' });
  await t.test('manager cannot suspend themselves', () => assert.equal(denied.status,'unavailable'));
  const { rows } = await admin.query(`SELECT count(*) FROM protected_audit.operator_account_events
    WHERE actor=$1 AND action='suspend' AND outcome='denied'`,[first.actor]);
  await t.test('denial is attributable', () => assert.equal(rows[0].count,'1'));
  await admin.query('REVOKE EXECUTE ON FUNCTION protected_audit.account_event(uuid,uuid,text,text,text) FROM principle_access_owner');
  try {
    await assert.rejects(execute(services,viewer,{...invitation,recipient:'rollback@example.test'}),{code:'42501'});
  } finally {
    await admin.query('GRANT EXECUTE ON FUNCTION protected_audit.account_event(uuid,uuid,text,text,text) TO principle_access_owner');
  }
  const lost = await admin.query("SELECT FROM firm_access.operator_accounts WHERE email='rollback@example.test'");
  await t.test('audit failure rolls back the invitation', () => assert.equal(lost.rowCount,0));
  await t.test('no email is sent before protected evidence commits', () =>
    assert.equal(mail.messages.length, initial + 2));
}

async function withdrawal(t, manager, { services, first, mail, sessions }) {
  const [session] = await manager.context().cookies();
  assert.ok(session, 'Manager session required for withdrawal');
  const viewer = { ...first, cookie:digest(session.value) };
  const recipient = 'withdraw@example.test';
  const applicant = { email:recipient, subject:'accounts.google.com:1234567895' };
  const invited = await execute(services,viewer,{ op:'invite',name:'Pending',recipient,reason:'onboarding' });
  assert.equal(invited.status,'accepted','Require the invitation before starting enrollment');
  const attempt = globalThis.crypto.randomUUID();
  const claim = await services.change(applicant,{
    op:'claim',recipient,reason:'onboarding',challenge:digest(codeFor(mail)),attempt,
  });
  assert.ok(claim?.actor,'Reservation must precede the delayed acknowledgment');
  const stop = await execute(services,viewer,{op:'withdraw',version:attempt,recipient,reason:'security'});
  assert.equal(stop.status,'updated','Require confirmed withdrawal');
  const late = await services.change(applicant,{
    op:'activated',recipient,reason:'onboarding',label:claim.actor,attempt,
  });
  await t.test('withdrawal survives delayed provider completion', () => assert.equal(late,null));
  await t.test('withdrawn setup cannot receive a sign-in binding', async () =>
    assert.equal(await sessions.directory(applicant.subject,recipient),undefined));
}

export { codeFor, expireDirectory, verifyLifecycle, withdrawal };
