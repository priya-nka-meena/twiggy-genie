import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { requireDatabaseUrl } from '../config/env.js';

let defaultPool: Pool | null = null;

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString });
}

export function getPool(): Pool {
  if (!defaultPool) {
    defaultPool = createPool(requireDatabaseUrl());
  }
  return defaultPool;
}

export async function closePool(): Promise<void> {
  if (defaultPool) {
    await defaultPool.end();
    defaultPool = null;
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  pool: Pool,
  sql: string,
  params: readonly unknown[] = []
): Promise<QueryResult<T>> {
  return pool.query<T>(sql, [...params]);
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original transaction error
    }
    throw error;
  } finally {
    client.release();
  }
}
