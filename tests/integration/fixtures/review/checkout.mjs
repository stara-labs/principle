import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('scripts/ci/readability.mjs');

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'principle-review-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
  const options = { cwd, env, encoding: 'utf8' };
  const git = (...args) => execFileSync('git', args, options);
  const write = (name, content) => writeFileSync(join(cwd, name), content);
  const remove = name => rmSync(join(cwd, name));
  const link = (target, name) => symlinkSync(target, join(cwd, name));
  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
  };
  function run(base = 'HEAD', actions = false) {
    const result = spawnSync(process.execPath, [script, base], {
      ...options, env: { ...env, GITHUB_ACTIONS: String(actions) }, timeout: 20000,
    });
    if (result.error) throw result.error;
    return result;
  }

  git('init', '--quiet');
  return { git, write, remove, link, commit, run };
}

export { checkout };
