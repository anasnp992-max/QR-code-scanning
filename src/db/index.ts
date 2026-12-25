import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';

let poolInstance: Pool | null = null;
let dbInstance: NodePgDatabase<typeof schema> | null = null;

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPostgresPool(): Pool | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return null;
  if (poolInstance) return poolInstance;

  const useSsl = process.env.DATABASE_SSL?.trim().toLowerCase() !== 'false';
  poolInstance = new Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  poolInstance.on('error', (err) => {
    console.error('[postgres] Unexpected idle client error:', err.message);
  });
  return poolInstance;
}

export function getPostgresDb(): NodePgDatabase<typeof schema> | null {
  if (dbInstance) return dbInstance;
  const pool = getPostgresPool();
  if (!pool) return null;
  dbInstance = drizzle(pool, { schema });
  return dbInstance;
}

export async function closePostgresPool(): Promise<void> {
  if (!poolInstance) return;
  try {
    await poolInstance.end();
  } catch (err) {
    console.warn('[postgres] Error closing pool:', err);
  }
  poolInstance = null;
  dbInstance = null;
}
