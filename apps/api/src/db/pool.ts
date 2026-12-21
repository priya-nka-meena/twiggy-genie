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

export interface TransactionOptions {
  isolationLevel?: 'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';
  readOnly?: boolean;
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {}
): Promise<T> {
  const client = await pool.connect();
  try {
    const modes: string[] = [];
    if (options.isolationLevel !== undefined) {
      modes.push(`ISOLATION LEVEL ${options.isolationLevel}`);
    }
    if (options.readOnly === true) {
      modes.push('READ ONLY');
    }
    await client.query(`BEGIN${modes.length > 0 ? ` ${modes.join(' ')}` : ''}`);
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
