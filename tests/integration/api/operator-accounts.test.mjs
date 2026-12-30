import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { accountStore } from '../../../apps/operator/accounts/accounts.repository.ts';
import { execute, digest } from '../../../apps/operator/accounts/workflow.ts';
import { issuerAccess } from '../../../apps/operator/identity/database/issuer.repository.ts';
import { operatorAccess } from '../../../apps/operator/server/database/operator.repository.ts';
import { capturedProviders } from '../fixtures/operator/accounts.mjs';
import { origin, serveOperator } from '../fixtures/operator/identity.mjs';
import { codeFor, expireDirectory, verifyLifecycle, withdrawal } from './operator-directory.mjs';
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
  mail.users.set(first.uid, { email: first.email, emailVerified: true, localId: first.uid, tenantId: 'operators-only',password });
  const services = { change, provider: mail.provider, domain: 'example.test' };
  const { chromium } = await import(process.env.INVITE_BROWSER);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function open(binding, enrolled = false) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    context.setDefaultTimeout(12000);
    await serveOperator(t, context, binding, fixture, { uid: binding.uid, enrolled }, entries,
      { ...services, users: mail.users });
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

async function invite(t, page, fixture) {
  const { second, mail, open, services } = fixture;
  await screenshot(page,'directory');
  await page.getByRole('button',{ name: 'Invite operator' }).click();
  await page.getByLabel('Full name').waitFor();
  await screenshot(page,'invite');
  await page.keyboard.press('Escape');
  await t.test('Escape returns focus to the invite action', async () => assert.equal(
    await page.getByRole('button',{name:'Invite operator'}).evaluate(el => el === globalThis.document.activeElement),true));
  const [session] = await page.context().cookies();
  assert.ok(session, 'Manager session required before testing duplicate invitation');
  const viewer = { ...fixture.first, cookie:digest(session.value) };
  const duplicate = await execute(services,viewer,{
    op:'invite',name:'Different name',recipient:second.email,reason:'onboarding',
  });
  await t.test('generic invite cannot adopt a reserved manager', () => assert.equal(duplicate.status,'unavailable'));
  await t.test('duplicate reserved address does not send', () => assert.equal(mail.messages.length,0));
  await t.test('Escape dismisses the dialog', async () => assert.equal(await page.getByRole('dialog').count(),0));
  await decide(page, second.email, 'Send invitation');
  assert.equal(mail.messages.length,1,'Require captured invitation before testing replacement');
  await t.test('focus remains on the result after submit', async () => assert.equal(
    await page.getByRole('status').evaluate(el => el === globalThis.document.activeElement),true));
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
  await t.test('uses the existing provider account', () => assert.equal(mail.users.size,2));
  await t.test('the recipient chose the credential', () => assert.ok(mail.users.get(second.uid).password === password));
  await t.test('claim does not issue a session', async () => assert.equal((await recipient.context().cookies()).length,0));
  await t.test('consumed code cannot run a second time', async () =>
    assert.equal((await execute(services,second,{ op:'claim',password,code:codeFor(mail) })).status,'unavailable'));
  return recipient;
}

async function enroll(t,page,admin, beforeFirstLogin) {
  // The signed tenant fixture orders password, setup and MFA in earlier seconds.
  // Advance the setup window by the same interval without relaxing the issuer.
  await admin.query("UPDATE firm_access.operator_accounts SET deadline=deadline-interval '60 seconds' WHERE state='enrolling'");
  await page.getByText('Continue to sign-in').click();
  await enterPassword(page);
  await submitSetup(page);
  await page.getByText(/Authenticator added/).waitFor();
  await t.test('authenticator enrollment alone leaves the browser signed out', async () =>
    assert.equal((await page.context().cookies()).length,0));
  if (beforeFirstLogin) await beforeFirstLogin();
  await enterPassword(page);
  await enterCode(page);
}

async function reopen(manager,email) {
  await manager.getByRole('button',{name:'Check status'}).click();
  await decide(manager,email,'Reopen setup');
}

async function delayedSignIn(t,manager,{ admin,second,mail,sessions }) {
  const factor = mail.users.get(second.uid).mfaInfo?.[0];
  assert.ok(factor?.enrolledAt,'Require confirmed provider enrollment before advancing the window');
  // Place expiry between the fixture's enrollment and the later fresh login.
  const end = Date.parse(factor.enrolledAt) / 1000 + 1;
  await admin.query('UPDATE firm_access.operator_accounts SET deadline=to_timestamp($1) WHERE actor=$2',[end,second.actor]);
  await reopen(manager,second.email);
  const binding = await sessions.directory(second.subject,second.email);
  await t.test('reopening preserves an enrolled factor’s original window before delayed first login', () =>
    assert.equal(binding?.enrollmentDeadline,end));
}

async function reopenWithoutFactor(t,manager,{ admin,mail },email) {
  await admin.query("UPDATE firm_access.operator_accounts SET deadline=now()-interval '1 minute' WHERE email=$1",[email]);
  const isOpen = async () => {
    const { rows } = await admin.query('SELECT deadline>now() AS open FROM firm_access.operator_accounts WHERE email=$1',[email]);
    return rows[0]?.open;
  };
  mail.behavior.uncertainLookup = true;
  try {
    await reopen(manager,email);
    await t.test('uncertain tenant lookup leaves setup closed',async () => assert.equal(await isOpen(),false));
  } finally {
    mail.behavior.uncertainLookup = false;
  }
  await reopen(manager,email);
  assert.equal(await isOpen(),true,'Require reviewed renewal of the account without a factor before enrollment');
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
  await t.test('cancellation prevents creation', () => assert.equal(mail.users.size,2));
  await decide(manager,email,'Send invitation');
  await claimCode(page,codeFor(mail));
  await page.getByText(/Password created/).waitFor();
  await reopenWithoutFactor(t,manager,fixture,email);
  await enroll(t,page,admin);
  await page.getByText(/Contact your administrator for an assignment/).waitFor();
  await t.test('third operator has no manager directory', async () =>
    assert.equal(await page.getByRole('button',{name:'Invite operator'}).count(),0));
  const forbidden = await page.evaluate(async () => {
    const response = await fetch('/internal/operators/action',{
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({op:'invite', name:'Fourth', recipient:'fourth@example.test',reason:'onboarding'}),
    });
    return response.status;
  });
  await t.test('a signed-in operator without manager rights cannot submit invitations', () => assert.equal(forbidden,403));
  await page.getByRole('link', { name:'Sign out' }).click();
  await page.getByRole('link', { name:'Cancel' }).click();
  await page.getByText(/Contact your administrator for an assignment/).waitFor();
  await t.test('cancel returns to the accessible directory', () => assert.equal(page.url(),url));
  const denied = await page.goto(origin + '/internal/onboarding');
  await t.test('a directory session cannot read the firm panel', () => assert.equal(denied.status(),403));
  await manager.getByRole('button',{name:'Check status'}).click();
  await decide(manager,email,'Sign out everywhere');
  await page.goto(url);
  await page.getByText(/Sign in again to check access/).waitFor();
  await t.test('session revocation closes the directory', async () =>
    assert.equal(await page.getByText(/Contact your administrator for an assignment/).count(),0));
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
  await enroll(t,recipient,admin, () => delayedSignIn(t,manager,fixture));
  await recipient.getByRole('link',{name:'Operators'}).click();
  await recipient.getByRole('button',{name:'Invite operator'}).waitFor();
  await t.test('new manager has a bound subject after fresh MFA', async () =>
    assert.equal((await sessions.directory(second.subject,second.email)).actor,second.actor));
  await thirdAccount(t,recipient,fixture);
  await verifyLifecycle(t,manager,fixture);
  await withdrawal(t,manager,fixture);
  await manager.getByRole('button', { name: 'Check status' }).click();
  await decide(manager,second.email,'Send password reset');
  await t.test('reset goes to the verified work account', () => assert.deepEqual(mail.resets,[second.email]));
  await recipient.reload();
  await recipient.getByText(/Sign in again to check access/).waitFor();
  await recipient.goto(url + '/forgot');
  await recipient.getByRole('button',{name:'Send password reset'}).click();
  await recipient.getByText(/If eligible/).waitFor();
  await t.test('forgot password honors the existing reset cooldown', () => assert.equal(mail.resets.length,1));
  await decide(manager,second.email,'Suspend access');
  await t.test('suspension closes issuer lookup', async () =>
    assert.equal(await sessions.directory(second.subject,second.email),undefined));
  await decide(manager,second.email,'Restore access');
  await t.test('reviewed restore retains the original UID', async () =>
    assert.equal((await sessions.directory(second.subject,second.email)).uid,second.uid));
  await expireDirectory(t,manager,fixture);
}
