import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { accountStore } from '../../../apps/operator/accounts/accounts.repository.ts';
import { execute, digest } from '../../../apps/operator/accounts/workflow.ts';
import { issuerAccess } from '../../../apps/operator/identity/database/issuer.repository.ts';
import { operatorAccess } from '../../../apps/operator/server/database/operator.repository.ts';
import { capturedProviders } from '../fixtures/operator/accounts.mjs';
import { origin, serveOperator } from '../fixtures/operator/identity.mjs';
import { login, registerOperator } from './operator-issuer.ts';
import { submitSetup } from './operator-setup.mjs';

const url = origin + '/internal/operators';
const password = 'directory-fixture';

async function connect(t) {
  const { FIXTURE_PORT, FIXTURE_PASSWORD, FIXTURE_SYSTEM } = process.env;
  if (!FIXTURE_PORT || !FIXTURE_PASSWORD || !FIXTURE_SYSTEM) throw Error('Missing disposable cluster');
  const admin = new pg.Pool({ host: '127.0.0.1', port: Number(FIXTURE_PORT), password: FIXTURE_PASSWORD,
    user: 'postgres', database: 'principle_staging' });
  t.after(() => admin.end());
  const { rows } = await admin.query('SELECT system_identifier FROM pg_control_system()');
  assert.equal(rows[0].system_identifier, FIXTURE_SYSTEM, 'Require disposable cluster');
  return admin;
}

async function provision(t, admin) {
  const first = await registerOperator(t, admin, 'primary@example.test');
  const second = await registerOperator(t, admin, 'backup@example.test', 'principle_staging_operator_backup');
  const panel = operatorAccess(await login(t, admin, first.user));
  const backup = operatorAccess(await login(t, admin, second.user));
  const sessions = issuerAccess(await login(t, admin, 'principle_staging_operator_issuer'));
  const pool = await login(t, admin, 'principle_staging_accounts');
  const change = await accountStore(pool);
  t.after(() => admin.query('DELETE FROM firm_access.operator_accounts'));
  await admin.query(`INSERT INTO firm_access.operator_accounts(actor,email,display_name,manager,uid,subject,state)
    VALUES ($1,$2,'Jordan Gray',true,$3,$4,'active'), ($5,$6,'Sam Green',true,$7,NULL,'reserved')`,
  [first.actor,first.email,first.uid,first.subject,second.actor,second.email,second.uid]);
  const fixture = { panel, sessions };
  const entries = [[first,panel],[{ ...second, subject: 'directory' }, backup]];
  const mail = capturedProviders(second);
  const services = { change, provider: mail.provider, domain: 'example.test' };
  const { chromium } = await import(process.env.INVITE_BROWSER);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function open(binding, enrolled = false) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    context.setDefaultTimeout(12000);
    await serveOperator(t, context, binding, fixture, { uid: binding.uid, enrolled }, entries,
      { ...services, password });
    return context.newPage();
  }
  return { first, second, open, admin, services, mail, sessions };
}

async function enterPassword(page) {
  const field = page.getByLabel('Password', { exact: true });
  await field.fill(password);
  await field.press('Enter');
}

async function enterCode(page) {
  const field = page.getByLabel('Authenticator code');
  await field.fill('012345');
  await field.press('Enter');
}

async function decide(page, person, action) {
  await page.locator('section').filter({ hasText: person }).getByRole('button',{ name: action }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').selectOption({ index: 1 });
  await dialog.getByRole('button',{ name: action }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button',{ name: 'Invite operator' }).waitFor();
}

async function screenshot(page, name) {
  if (!process.env.CAPTURE_102) return;
  await page.evaluate(() => globalThis.document.fonts.ready);
  for (const colorScheme of ['light','dark']) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: 'docs/engineering/evidence/pri-102/' + name + '-' + colorScheme + '.png', fullPage: true });
  }
}

async function claimCode(page, code) {
  await page.goto(url + '/setup');
  await page.getByLabel('Invitation code').fill(code);
  await page.getByLabel('New password').fill(password);
  await page.getByRole('button',{ name: 'Create password' }).click();
}

function codeFor(mail) {
  return mail.messages.at(-1).text.split('\n\n')[3];
}

async function invite(t, page, fixture) {
  const { second, mail, open, services } = fixture;
  await screenshot(page,'directory');
  await page.getByRole('button',{ name: 'Invite operator' }).click();
  await page.keyboard.press('Escape');
  await t.test('Escape dismisses the dialog', async () => assert.equal(await page.getByRole('dialog').count(),0));
  await decide(page, second.email, 'Send invitation');
  assert.equal(mail.messages.length,1,'Require captured invitation before testing replacement');
  const original = codeFor(mail);
  await t.test('invitation addresses only the reserved operator', () =>
    assert.deepEqual(mail.messages[0].to,[second.email]));
  await t.test('a code for one address cannot be claimed under another IAP account', async () =>
    assert.equal((await execute(services,fixture.first,{ op:'claim',password,code:original })).status,'unavailable'));
  await decide(page, second.email, 'Resend invitation');
  const recipient = await open(second);
  await recipient.setViewportSize({ width: 375, height: 750 });
  await recipient.goto(url + '/setup');
  await screenshot(recipient,'setup');
  await t.test('setup fits a narrow screen', async () =>
    assert.equal(await recipient.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),true));
  await claimCode(recipient,original);
  await recipient.getByText(/Setup couldn’t be confirmed/).waitFor();
  await t.test('superseded code leaves the original UID disabled', () => assert.equal(mail.users.get(second.uid).disabled,true));
  await claimCode(recipient,codeFor(mail));
  await recipient.getByText(/Password created/).waitFor();
  await t.test('uses the existing provider account', () => assert.equal(mail.users.size,1));
  await t.test('the recipient chose the credential', () => assert.ok(mail.users.get(second.uid).password === password));
  await t.test('claim does not issue a session', async () => assert.equal((await recipient.context().cookies()).length,0));
  await t.test('consumed code cannot run a second time', async () =>
    assert.equal((await execute(services,second,{ op:'claim',password,code:codeFor(mail) })).status,'unavailable'));
  return recipient;
}

async function enroll(t,page,admin) {
  // The signed tenant fixture orders password, setup and MFA in earlier seconds.
  // Advance the setup window by the same interval without relaxing the issuer.
  await admin.query("UPDATE firm_access.operator_accounts SET deadline=deadline-interval '60 seconds' WHERE state='enrolling'");
  await page.getByText('Continue to sign-in').click();
  await enterPassword(page);
  await submitSetup(page);
  await page.getByText(/Authenticator added/).waitFor();
  await t.test('authenticator enrollment alone leaves the browser signed out', async () =>
    assert.equal((await page.context().cookies()).length,0));
  await enterPassword(page);
  await enterCode(page);
}

async function thirdAccount(t, manager, fixture) {
  const { mail, sessions, open, admin } = fixture;
  const email = 'third@example.test';
  mail.behavior.loseResponse = true;
  await manager.getByRole('button',{ name:'Invite operator' }).click();
  const dialog = manager.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Taylor Lane');
  await dialog.getByLabel('Work email').fill(email);
  await dialog.getByLabel('Reason').selectOption('onboarding');
  await dialog.getByRole('button',{ name:'Send invitation' }).click();
  await manager.locator('section').filter({ hasText:email }).getByText(/Delivery unconfirmed/).waitFor();
  await t.test('lost Resend response does not cause a second send', () =>
    assert.equal(mail.messages.filter(item => item.to.includes(email)).length,1));
  mail.behavior.loseResponse = false;
  await decide(manager,email,'Cancel invitation');
  const subject = 'accounts.google.com:1234567892';
  const { rows: [entry] } = await admin.query('SELECT actor FROM firm_access.operator_accounts WHERE email=$1',[email]);
  const page = await open({ email,subject,uid:entry.actor });
  await claimCode(page,codeFor(mail));
  await page.getByText(/Setup couldn’t be confirmed/).waitFor();
  await t.test('cancellation prevents creation', () => assert.equal(mail.users.size,1));
  await decide(manager,email,'Send invitation');
  await claimCode(page,codeFor(mail));
  await page.getByText(/Password created/).waitFor();
  await enroll(t,page,admin);
  await page.getByText(/Contact your administrator for an assignment/).waitFor();
  await t.test('third operator has no manager directory', async () =>
    assert.equal(await page.getByRole('button',{name:'Invite operator'}).count(),0));
  await t.test('third operator has no named provisioning login', async () =>
    assert.equal((await sessions.directory(subject,email)).user,'directory'));
}

test('operator accounts through the management and sign-in services', async t => {
  const admin = await connect(t);
  await t.test('operator journey', child => journey(child,admin));
});

async function journey(t, admin) {
  const fixture = await provision(t,admin);
  const { first, second, open, mail, sessions } = fixture;
  const manager = await open(first,true);
  await manager.goto(origin + '/internal/sign-in');
  await enterPassword(manager);
  await enterCode(manager);
  await manager.getByRole('link',{name:'Operators'}).click();
  await manager.getByText(second.email,{exact:false}).waitFor();
  const recipient = await invite(t,manager,fixture);
  await enroll(t,recipient,admin);
  await recipient.getByRole('link',{name:'Operators'}).click();
  await recipient.getByRole('button',{name:'Invite operator'}).waitFor();
  await t.test('new manager has a bound subject after fresh MFA', async () =>
    assert.equal((await sessions.directory(second.subject,second.email)).actor,second.actor));
  await thirdAccount(t,recipient,fixture);
  await verifyLifecycle(t,manager,fixture);
  await manager.getByRole('button', { name: 'Check status' }).click();
  await decide(manager,second.email,'Send password reset');
  await t.test('reset goes to the verified work account', () => assert.deepEqual(mail.resets,[second.email]));
  await recipient.reload();
  await recipient.getByText(/Sign in again to check access/).waitFor();
  await decide(manager,second.email,'Suspend access');
  await t.test('suspension closes issuer lookup', async () =>
    assert.equal(await sessions.directory(second.subject,second.email),undefined));
  await decide(manager,second.email,'Restore access');
  await t.test('reviewed restore retains the original UID', async () =>
    assert.equal((await sessions.directory(second.subject,second.email)).uid,second.uid));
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
  const version = pending.accounts.find(person => person.email === recipient).version;
  const replace = () => execute(services,viewer,{...invitation, op:'resend', version});
  await Promise.all([replace(),replace()]);
  await t.test('only one replacement wins for the reviewed invitation', () =>
    assert.equal(mail.messages.length,initial + 2));
  await admin.query("UPDATE firm_access.operator_accounts SET deadline=now() WHERE email=$1",[recipient]);
  const expired = await execute(services,{ subject:'accounts.google.com:1234567893',email:recipient },
    {op:'claim',code:codeFor(mail),password});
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
