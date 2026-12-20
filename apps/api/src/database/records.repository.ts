import {
  DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';

// Public compatibility tables only. Migration history belongs to the release job.
type RecordsSchema = {
  schema_migrations: { version: number };
  synthetic_records: { key: string; label: string };
};

type ReadOne = <Row extends Record<string, unknown>>(statement: CompiledQuery<Row>) => Promise<Row>;

const requiredSchemaVersion = 1;
const sampleRecordKey = 'sample-return';

// Compile once. Only the deadline-aware pg adapter may acquire or use a connection.
const builder = new Kysely<RecordsSchema>({
  dialect: {
    createDriver: () => new DummyDriver(),
    createAdapter: () => new PostgresAdapter(),
    createIntrospector: db => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
}).withSchema('public');

const ledger = builder.selectFrom('schema_migrations')
  .select('version')
  .where('version', '=', requiredSchemaVersion);

const readiness = ledger.compile();
// One snapshot distinguishes a missing ledger row (unavailable) from an unseeded sample.
const sample = ledger
  .leftJoin('synthetic_records', join => join.on('synthetic_records.key', '=', sampleRecordKey))
  .select(['synthetic_records.key', 'synthetic_records.label'])
  .compile();

function checkVersion(version: number) {
  if (version !== requiredSchemaVersion) throw new Error('Required database migration is missing');
}

function createRecordRepository(readOne: ReadOne) {
  return {
    async checkReadiness() {
      const row = await readOne(readiness);
      checkVersion(row.version);
    },
    async readSample() {
      const { version, key, label } = await readOne(sample);
      checkVersion(version);
      if (key === null && label === null) return null;
      if (key !== sampleRecordKey || typeof label !== 'string') throw new Error('Unexpected sample record');
      return { key, label };
    },
  };
}

export { createRecordRepository, requiredSchemaVersion, sampleRecordKey };
export type { RecordsSchema };
