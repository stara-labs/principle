import assert from 'node:assert/strict';

export async function exercisePage(origin: string, token: string, mail: string[]) {
  const { chromium } = await import(process.env.INVITE_BROWSER!);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    page.setDefaultTimeout(5000);
    const url = origin + '/admin/invitations';
    assert.equal((await page.goto(url)).status(), 403);
    await page.context().addCookies([{url: origin.replace('http:', 'https:'), name:'__Host-principle', value:token,
      secure:true, httpOnly:true, sameSite:'Strict'}]);
    assert.equal((await page.goto(url)).status(), 200);
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    const text = (value:string) => page.getByText(value,{exact:true}).waitFor();
    async function act(name:string) {
      const complete = page.waitForResponse((response:any) => response.request().method() === 'POST');
      await button(name).press('Enter');
      assert.equal((await complete).status(),200);
      await page.locator('fieldset:enabled').waitFor();
    }
    async function issue(address:string) {
      const input = page.getByLabel('Work email',{exact:true});
      await input.fill(address);
      await input.press('Tab');
      assert.ok(await button('Send invitation').evaluate((node:HTMLElement) => document.activeElement === node));
      await act('Send invitation');
      await text(address);
    }
    async function cancel() {
      await button('Cancel invitation').press('Enter');
      await act('Confirm cancellation');
      await text('No pending invitations.');
    }
    await text('No pending invitations.');
    // Drop both the committed response and the first follow-up read.
    // Manual recovery must reuse the original action, including after a failed read.
    const start = mail.length;
    await page.route('**/api/admin/invitations', async (route:any) => {
      if (route.request().method() === 'POST') await route.fetch();
      await route.abort();
    }, { times: 2 });
    await page.getByLabel('Work email',{exact:true}).fill('recover@example.test');
    await button('Send invitation').press('Enter');
    await page.getByText(/Invitations unavailable/).waitFor();
    await button('Refresh list').click();
    await act('Retry issue');
    await text('recover@example.test');
    assert.equal(mail.length,start+1);
    await cancel();
    await issue('lost@example.test');
    const count = mail.length;
    await act('Check delivery');
    await text('Accepted for delivery');
    assert.equal(mail.length,count);
    const expiry = await page.locator('time').getAttribute('datetime');
    await act('Resend');
    await button('Check delivery').waitFor();
    assert.equal(await page.locator('time').getAttribute('datetime'),expiry);
    assert.equal(mail.length,count+1);
    await button('Correct email').press('Enter');
    await page.getByLabel('New work email').fill('fixed@example.test');
    await act('Cancel and replace');
    await text('fixed@example.test');
    assert.equal(await page.getByText('lost@example.test').count(),0);
    await cancel();
    await issue('failed@example.test');
    await page.getByText(/Sending failed/).waitFor();
    await cancel();
    await page.emulateMedia({forcedColors:'active'});
    await issue('unknown@example.test');
    const before = mail.length;
    await act('Check delivery');
    assert.equal(mail.length,before);
    assert.equal(await button('Resend').count(),0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await cancel();
  } finally {
    await browser.close();
  }
}
