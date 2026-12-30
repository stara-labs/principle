import { performance } from 'node:perf_hooks';
import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createRecordRepository, requireReadiness, sampleRecordKey, type ReadModels } from './database/records.repository.ts';
import { loadStatements } from './database/statements.ts';

const statements = await loadStatements('read-deadline');
const databaseDeadlineMs = 750;
const startupWarmupMs = 5_000;

class DatabaseDeadlineError extends Error {}

// PrismaPg accepts a pool. Route its reads to the connection already owned by
// the request, so a deadline can destroy the socket even if a query stalls.
class CheckedOutPool extends pg.Pool {
  constructor(client: PoolClient) {
    super();
    // PrismaPg uses the promise-based array overload. Check the wire type
    // before Prisma can coerce a bigint readiness ID into a valid-looking Int.
    const read = async (command: pg.QueryArrayConfig) => {
      if (command.rowMode !== 'array') throw new Error('Unexpected record query');
      const result = await client.query(command);
      for (const field of result.fields) {
        const expected = field.name === 'id' ? pg.types.builtins.INT4 : pg.types.builtins.TEXT;
        if (field.dataTypeID !== expected) throw new Error('Unexpected record column type');
      }
      return result;
    };
    this.query = read as Pool['query'];
  }

  override connect(): never {
    throw new Error('A record read cannot acquire another connection');
  }
}

const clients = new WeakMap<PoolClient, PrismaClient>();

function modelsFor(connection: PoolClient) {
  const existing = clients.get(connection);
  if (existing) return existing;
  const adapter = new PrismaPg(new CheckedOutPool(connection));
  const models = new PrismaClient({ adapter });
  clients.set(connection, models);
  connection.once('end', () => {
    clients.delete(connection);
    void models.$disconnect();
  });
  return models;
}

async function readSnapshot<T>(
  pool: Pool,
  read: (models: ReadModels, checkDeadline: () => void) => Promise<T>,
  budgetMs = databaseDeadlineMs,
) {
  const deadline = performance.now() + budgetMs;
  const timedOut = new DatabaseDeadlineError('Database deadline exceeded');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let client: PoolClient | undefined;
  let expired = false;
  let discard = true;

  const clientError = Promise.withResolvers<never>();
  function onClientError(error: Error) {
    discard = true;
    clientError.reject(error);
  }

  function release(destroy: boolean) {
    const acquired = client;
    client = undefined;
    if (!acquired) return;
    try {
      acquired.release(destroy);
    } finally {
      acquired.removeListener('error', onClientError);
    }
  }

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(timedOut);
      release(true);
    }, budgetMs);
  });

  function checkDeadline() {
    if (expired || performance.now() >= deadline) throw timedOut;
  }

  async function execute() {
    const acquired = await pool.connect();
    client = acquired;
    acquired.on('error', onClientError);
    if (expired || performance.now() >= deadline) {
      release(true);
      throw timedOut;
    }
    await acquired.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Include pool wait and transaction setup in the remaining query budget.
    const remainingMs = Math.min(databaseDeadlineMs, Math.floor(deadline - performance.now()));
    if (expired || remainingMs < 1) throw timedOut;
    await acquired.query(statements['read-deadline'], [`${remainingMs}ms`]);
    checkDeadline();
    const result = await read(modelsFor(acquired), checkDeadline);
    checkDeadline();
    await acquired.query('COMMIT');
    checkDeadline();
    discard = false;
    return result;
  }

  try {
    return await Promise.race([timeout, clientError.promise, execute()]);
  } finally {
    clearTimeout(timer);
    release(discard);
  }
}

function createDatabase(pool: Pool, closePool?: () => Promise<void>) {
  // An idle connection can fail independently of any request.
  pool.on('error', () => {});

  return {
    ...createRecordRepository(read => readSnapshot(pool, read)),
    close: closePool ?? (() => pool.end()),
  };
}

// Prisma loads its query compiler on first use. Exercise the actual model before
// listen, without caching the result or changing any HTTP or SQL deadline.
async function prepareDatabase(pool: Pool, closePool: () => Promise<void>) {
  const database = createDatabase(pool, closePool);
  try {
    await readSnapshot(pool, requireReadiness, startupWarmupMs);
  } catch (error) {
    // Liveness must still work while the schema is unavailable.
    const reason = error instanceof DatabaseDeadlineError ? 'deadline exceeded' : 'read unavailable';
    console.warn(`Database warmup failed (${reason}).`);
  }
  return database;
}

export { createDatabase, databaseDeadlineMs, DatabaseDeadlineError, prepareDatabase, sampleRecordKey };
