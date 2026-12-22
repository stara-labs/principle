import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { FirmFeatures } from '../../../apps/operator/web/src/FirmFeatures';
import { view } from './dom';

const setting = {
  label: 'Synthetic firm', firm: 'north', released: true, feature: 'memberEntry', version: 'first',
};

async function showFeatures(rows: object[]) {
  const { root, mount } = view();
  const writes: RequestInit[] = [];
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path !== '/internal/api/features') throw new Error('Unexpected operator path');
    if (options.method === 'POST') {
      writes.push(options);
      throw new Error('Reply lost');
    }
    return Response.json(rows);
  });
  await act(async () => root.render(<FirmFeatures />));
  async function choose(index: number, value: string) {
    const select = mount.querySelectorAll('select')[index];
    if (!select) throw new Error('Missing operator selection ' + index);
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  async function click(label: string) {
    const button = [...mount.querySelectorAll('button')].find(button => button.textContent === label);
    if (!button || button.disabled) throw new Error('Expected an available ' + label + ' action');
    await act(async () => button.click());
  }
  const message = () => mount.querySelector('[role=status]')?.textContent;
  return { choose, click, writes, message };
}

it('an empty assignment explains why the operator has no controls', async () => {
  const page = await showFeatures([]);
  expect(page.message()).toBe('No firms assigned for feature management.');
});

for (const { enabled, action, confirmation, expected } of [
  { enabled: false, action: 'Enable', confirmation: 'enabling', expected: { enabled: true, confirm: 'enable' } },
  { enabled: true, action: 'Disable', confirmation: 'disabling', expected: { enabled: false, confirm: 'disable' } },
]) {
  async function submit() {
    const page = await showFeatures([{ ...setting, enabled }]);
    await page.choose(0, setting.firm);
    await page.click(action + ' member sign-in');
    await page.choose(1, 'approved_rollout');
    await page.click('Confirm ' + confirmation + ' member sign-in');
    return page;
  }

  it(action + ' binds the reviewed value and confirmation to one request, even after a lost reply', async () => {
    const { writes } = await submit();
    expect(writes.map(request => JSON.parse(String(request.body)))).toEqual([{
      firm: setting.firm, feature: setting.feature, expected: setting.version, reason: 'approved_rollout', ...expected,
    }]);
  });

  it(action + ' stays unconfirmed when the original setting is read back', async () => {
    const page = await submit();
    expect(page.message()).toBe('Change unconfirmed. Check the current settings before taking further action.');
  });
}
