import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { MIGRATIONS_DIR } from '../config/paths.js';
import { closePool, getPool, withTransaction } from './pool.js';

export async function runMigrations(
  pool: Pool,
  migrationsDir: string = MIGRATIONS_DIR
): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version     TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const appliedResult = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations'
  );
  const appliedVersions = new Set(appliedResult.rows.map((row) => row.version));

  const newlyApplied: string[] = [];

  for (const fileName of sqlFiles) {
    if (appliedVersions.has(fileName)) {
      continue;
    }

    const fullPath = join(migrationsDir, fileName);
    const sql = await readFile(fullPath, 'utf-8');

    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [fileName]);
    });

    newlyApplied.push(fileName);
  }

  return newlyApplied;
}

const isMain =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const pool = getPool();
  runMigrations(pool)
    .then((applied) => {
      if (applied.length === 0) {
        console.log('No pending migrations.');
      } else {
        console.log(`Applied migrations: ${applied.join(', ')}`);
      }
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
