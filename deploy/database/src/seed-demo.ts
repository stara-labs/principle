import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import type { Pool } from 'pg';
import { verifySchema } from './verify.ts';

async function seed(pool: Pool, lock: string, guard: AbortController) {
  const adapter = new PrismaPg(pool, { onConnectionError: () => guard.abort() });
  const db = new PrismaClient({ adapter });
  try {
    await db.$transaction(async tx => {
      // Only the packaged lock.sql is used here. The write and advisory lock
      // share one connection, so losing that socket also aborts the seed.
      await tx.$executeRaw(Prisma.raw(lock));
      await verifySchema(pool);
      guard.signal.throwIfAborted();
      await tx.syntheticRecord.upsert({
        where: { key: 'sample-return' },
        create: { key: 'sample-return', label: 'Sample return' },
        update: {},
      });
      guard.signal.throwIfAborted();
    }, { timeout: 120_000 });
  } finally {
    await db.$disconnect();
  }
}

export { seed };
