import type { TestContext } from 'node:test';
import type { memberProvider, Person } from '../identity/member-provider.ts';

// Playwright error messages may echo field values, locators and request bodies.
// Report the failed step without retaining the original exception or its cause.
function bounded(step: string) {
  return (): never => { throw new Error('staff browser / ' + step); };
}

async function memberBrowser(t: TestContext, origin: string, provider: ReturnType<typeof memberProvider>) {
  const { chromium } = await import(process.env.INVITE_BROWSER!);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  return async function participant(person: Person) {
    const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await context.route('**/*', (route: { request(): { url(): string }; continue(): Promise<void>; abort(): Promise<void> }) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.route('https://identitytoolkit.googleapis.com/**', provider.authenticator(person));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const press = (name: string) => button(name).press('Enter');
    const heading = (name: string) => page.locator('h1:focus').filter({ hasText: name }).waitFor().catch(bounded('expected focused heading'));
    async function verify(link: string) {
      await page.goto(link).catch(bounded('open invitation'));
      await press('Verify work email');
      await authenticate();
    }
    async function authenticate() {
      await page.getByLabel('Work email').fill(person.email).catch(bounded('enter invited address'));
      await page.getByLabel('Password').fill('synthetic-only').catch(bounded('enter password'));
      await press('Sign in');
      await page.getByLabel('Six-digit code').fill('000000').catch(bounded('complete authenticator'));
      await press('Verify code');
    }
    async function capture(state: string) {
      const out = process.env.MEMBER_CAPTURES;
      if (!out) return;
      for (const [width, colorScheme] of [[1280, 'light'], [1280, 'dark'], [320, 'light']] as const) {
        await page.setViewportSize({ width, height: 720 });
        await page.emulateMedia({ colorScheme });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.screenshot({ path: out + '/' + state + '-' + width + '-' + colorScheme + '.jpg', quality: 88, fullPage: true });
      }
    }
    // Use the page's cookie handling for protected reads and writes. The
    // standalone HTTP client doesn't send Secure cookies over loopback HTTP.
    const status = (path: string, data?: object, member?: string) => page.evaluate(
      async ({ path, data, member }: { path: string; data?: object; member?: string }) => {
        if (!data) return (await fetch(path)).status;
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (member) headers['x-principle-member'] = member;
        return (await fetch(path, { method: 'POST', headers, body: JSON.stringify(data) })).status;
      }, { path, data, member }).catch(bounded('check protected action'));
    return { page, context, button, press, heading, verify, authenticate, capture, status };
  };
}

type OpenBrowser = Awaited<ReturnType<typeof memberBrowser>>;
type Participant = Awaited<ReturnType<OpenBrowser>>;

export { bounded, memberBrowser };
export type { Participant };
