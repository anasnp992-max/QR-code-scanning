import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';

let poolInstance: Pool | null = null;
let dbInstance: NodePgDatabase<typeof schema> | null = null;

const PLACEHOLDER_HOSTS = new Set([
  'base',
  'host',
  'hostname',
  'your-host',
  'your_host',
  'db-host',
  'example.com',
  'postgres-host',
]);

export function getPostgresConfigIssue(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) return 'DATABASE_URL is not set.';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'DATABASE_URL is not a valid URL.';
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    return 'DATABASE_URL must start with postgres:// or postgresql://.';
  }
  const host = parsed.hostname.trim().toLowerCase();
  if (!host || PLACEHOLDER_HOSTS.has(host)) {
    return `DATABASE_URL uses an invalid placeholder host ("${host || 'empty'}").`;
  }
  if (raw.includes('[YOUR-PASSWORD]') || raw.toUpperCase().includes('%5BYOUR-PASSWORD%5D')) {
    return 'Replace [YOUR-PASSWORD] in DATABASE_URL with your real Supabase database password.';
  }
  return null;
}

export function isSupabaseUrl(): boolean {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host.endsWith('.supabase.co') || host.endsWith('.pooler.supabase.com');
  } catch {
    return false;
  }
}

export function isPostgresConfigured(): boolean {
  return getPostgresConfigIssue() === null;
}

export function getPostgresPool(): Pool | null {
  if (!isPostgresConfigured()) return null;
  const url = process.env.DATABASE_URL!.trim();
  if (poolInstance) return poolInstance;

  const sslEnv = process.env.DATABASE_SSL?.trim().toLowerCase();
  const useSsl = isSupabaseUrl() ? true : sslEnv !== 'false';
  poolInstance = new Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  poolInstance.on('error', (err) => {
    console.warn('[postgres] Idle client warning:', err.message);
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
