import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import istanbul from 'istanbul-lib-instrument';

function instrument(code, filename) {
  const instrumenter = istanbul.createInstrumenter({
    esModules: true, parserPlugins: filename.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
    produceSourceMap: true, compact: false,
  });
  const transformed = instrumenter.instrumentSync(code, filename);
  return { code: transformed, map: instrumenter.lastSourceMap(), counts: instrumenter.lastFileCoverage() };
}

// Only passed to the coverage run. Count original TS/TSX before Vite strips types.
function webCoverage() {
  const dir = process.env.PRINCIPLE_COVERAGE_DIR;
  if (!dir) throw new Error('Missing coverage directory');
  const expected = new Set(JSON.parse(readFileSync(join(dir, 'sources.json'), 'utf8')));
  return {
    plugins: [{
      name: 'web-coverage',
      enforce: 'pre',
      transform(code, id) {
        if (!expected.has(id)) return;
        const { code: transformed, map } = instrument(code, id);
        return { code: transformed, map };
      },
    }],
    test: { setupFiles: ['tests/ops/web-coverage.setup.mjs'] },
  };
}

export { webCoverage as default, instrument };
