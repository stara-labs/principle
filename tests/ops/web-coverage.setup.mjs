import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll } from 'vitest';

afterAll(() => {
  writeFileSync(join(process.env.PRINCIPLE_COVERAGE_DIR, 'capture-' + randomUUID() + '.json'),
    JSON.stringify(globalThis.__coverage__ ?? {}));
});
