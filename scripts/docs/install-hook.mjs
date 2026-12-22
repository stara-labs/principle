import { execFileSync, spawnSync } from 'node:child_process';
import { access, constants, readdir } from 'node:fs/promises';

async function install() {
  await access('.githooks/pre-commit', constants.X_OK);
  const configured = spawnSync('git', ['config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  if (configured.status === 0 && configured.stdout.trim() === '.githooks') {
    console.log('The versioned hooks are already enabled.');
    return;
  }
  if (configured.status !== 1) throw new Error('Preserve the existing core.hooksPath.');
  const directory = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8' }).trim();
  const hooks = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  if (hooks.some(file => !file.endsWith('.sample'))) throw new Error('Preserve the existing Git hooks.');
  execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks']);
  console.log('Enabled the versioned hooks for this clone, including linked worktrees.');
}

install().catch(error => {
  console.error(error.message, 'See CONTRIBUTING.md for manual integration.');
  process.exitCode = 1;
});
