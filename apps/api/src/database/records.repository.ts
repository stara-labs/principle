import type { PrismaClient } from '@prisma/client';

type ReadModels = Pick<PrismaClient, 'databaseReadiness' | 'syntheticRecord'>;
type RecordRead<T> = (models: ReadModels, checkDeadline: () => void) => Promise<T>;
type ReadSnapshot = <T>(read: RecordRead<T>) => Promise<T>;

const sampleRecordKey = 'sample-return';

// Keep readiness independent of both migration history and the optional sample.
async function requireReadiness(models: ReadModels) {
  const rows = await models.databaseReadiness.findMany({
    where: { id: 1 }, select: { id: true }, take: 2,
  });
  if (rows.length !== 1 || rows[0].id !== 1) throw new Error('Database readiness check failed');
}

function createRecordRepository(readSnapshot: ReadSnapshot) {
  return {
    checkReadiness: () => readSnapshot(requireReadiness),
    readSample: () => readSnapshot(async (models, checkDeadline) => {
      await requireReadiness(models);
      checkDeadline();
      const rows = await models.syntheticRecord.findMany({
        where: { key: sampleRecordKey }, select: { key: true, label: true }, take: 2,
      });
      if (rows.length === 0) return null;
      const { key, label } = rows[0];
      if (rows.length !== 1 || key !== sampleRecordKey || typeof label !== 'string') {
        throw new Error('Unexpected sample record');
      }
      return { key, label };
    }),
  };
}

export { createRecordRepository, requireReadiness, sampleRecordKey };
export type { ReadModels, RecordRead };
