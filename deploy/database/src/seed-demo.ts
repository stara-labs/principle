import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { Pool } from 'pg';

async function seed(pool: Pool) {
  const db = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    await db.syntheticRecord.upsert({
      where: { key: 'sample-return' },
      create: { key: 'sample-return', label: 'Sample return' },
      update: {},
    });
  } finally {
    await db.$disconnect();
  }
}

export { seed };
