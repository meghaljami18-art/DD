import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

const MIGRATION_LOCK_KEY = 88421001;

export interface MigrationState {
  configured: boolean;
  migrated: boolean;
  appliedVersions: string[];
  error: string | null;
}

export function getDatabaseUrl(): string {
  return (process.env.DATABASE_URL ?? '').trim();
}

export function createDatabasePool(connectionString = getDatabaseUrl()): Pool | null {
  if (!connectionString) {
    return null;
  }

  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  pool.on('error', (err) => {
    console.error('Unexpected PostgreSQL pool error:', err.message);
  });

  return pool;
}

export async function runMigrations(
  pool: Pool,
  migrationsDir: string,
): Promise<{ appliedNow: string[]; allApplied: string[] }> {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const client = await pool.connect();
  let lockAcquired = false;

  try {
    // Advisory lock prevents concurrent server instances from executing the same migration twice.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const existingRes = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    );
    const appliedSet = new Set(existingRes.rows.map((r) => r.version));
    const appliedNow: string[] = [];

    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        appliedSet.add(file);
        appliedNow.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    }

    return {
      appliedNow,
      allApplied: Array.from(appliedSet).sort(),
    };
  } finally {
    if (lockAcquired) {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    }
    client.release();
  }
}
