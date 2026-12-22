import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { approvedTarget, observeReceipt, requireCheck, requireSeparateRestore, type Target } from './checker.ts';
import { scopedLogins } from './passfile.ts';

// Only fixed labels leave this process on configuration or database errors.
let phase = 'approved inputs';

async function localReceipt(source: Target, target: Target) {
  phase = 'scoped credentials';
  const logins = await scopedLogins(target.owner, target.port);
  return observeReceipt(source, target, { logins }, current => { phase = current; });
}

async function main() {
  const [mode, ...paths] = process.argv.slice(2);
  if (mode === 'capture') {
    requireCheck(paths.length === 0);
    const source = approvedTarget(JSON.parse(await text(process.stdin)));
    const receipt = await localReceipt(source, source);
    return process.stdout.write(receipt);
  }

  requireCheck(mode === 'compare' && paths.length === 2);
  const [sourcePath, receiptPath] = paths;
  const target = approvedTarget(JSON.parse(await text(process.stdin)));
  const [approval, expected] = await Promise.all([readFile(sourcePath, 'utf8'), readFile(receiptPath, 'utf8')]);
  const source = approvedTarget(JSON.parse(approval));
  requireCheck(/^staging-002:[0-9a-f]{64}\n$/.test(expected));
  phase = 'separate target and approved identities';
  requireSeparateRestore(source, target);

  const receipt = await localReceipt(source, target);
  phase = 'source and restore comparison';
  requireCheck(expected === receipt);
  console.log('Staging 002 baseline matches. Independent restore review required.');
}

try {
  await main();
} catch {
  console.error('Staging 002 hold at ' + phase + '.');
  process.exitCode = 1;
}
