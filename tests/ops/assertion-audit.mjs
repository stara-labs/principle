// Inventory source sites in one committed tree. This is a review aid, not a gate.
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', '--verify', '--end-of-options', (process.argv[2] ?? 'HEAD') + '^{commit}');
const totals = [0, 0, 0, 0, 0];
console.log('path declarations multiple assertions inLoops hooks');
for (const path of git('ls-tree', '-r', '--name-only', revision, 'tests').split('\n')) {
  if (!/\.(mjs|tsx?)$/.test(path)) continue;
  const file = ts.createSourceFile(path, git('show', revision + ':' + path), ts.ScriptTarget.Latest, true);
  let declarations = 0, multiple = 0, assertions = 0, inLoops = 0, hooks = 0;
  function visit(node, test, loop = false) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(file);
      if (/^(test|it|t\.test)$|^it\.each\(/.test(name)) {
        const current = { count: 0 };
        declarations++;
        ts.forEachChild(node, child => visit(child, current, loop));
        if (current.count > 1) multiple++;
        return;
      }
      if (/^assert(\.|$)|^expect$/.test(name)) {
        assertions++;
        if (test) test.count++;
        if (loop) inLoops++;
      }
      if (/^(before|after)(Each)?$|^t\.after$|^onTestFinished$/.test(name)) hooks++;
    }
    ts.forEachChild(node, child => visit(child, test, loop || ts.isIterationStatement(node, false)));
  }
  visit(file);
  const counts = [declarations, multiple, assertions, inLoops, hooks];
  counts.forEach((count, i) => { totals[i] += count; });
  if (counts.some(Boolean)) console.log(path, ...counts);
}
console.log('total', ...totals);
