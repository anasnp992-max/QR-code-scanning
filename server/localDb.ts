import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.LOCAL_DB_DIR?.trim()
  ? path.resolve(process.env.LOCAL_DB_DIR.trim())
  : path.resolve(process.cwd(), 'data');

const DB_PATH = path.join(DATA_DIR, 'dineflow.sqlite');

export const ALLOWED_LOCAL_COLLECTIONS = new Set([
  'restaurants',
  'branches',
  'categories',
  'products',
  'tables',
  'orders',
  'serviceRequests',
  'notifications',
  'auditLogs',
  'advanced',
  'fulfillmentSettings',
]);

export const PUBLIC_MENU_COLLECTIONS = [
  'restaurants',
  'branches',
  'categories',
  'products',
  'tables',
  'fulfillmentSettings',
] as const;

let dbInstance: DatabaseSync | null = null;

function ensureDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS kv_collections (
      collection TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (collection, doc_id)
    );

    CREATE INDEX IF NOT EXISTS idx_kv_collection_updated
      ON kv_collections (collection, updated_at DESC);

    CREATE TABLE IF NOT EXISTS rbac_state (
      key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backup_snapshots (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      branch_ids_json TEXT NOT NULL,
      modules_json TEXT NOT NULL,
      include_roles INTEGER NOT NULL DEFAULT 1,
      record_count INTEGER NOT NULL DEFAULT 0,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      file_name TEXT NOT NULL,
      format_version TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backup_snapshots_created
      ON backup_snapshots (created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS restore_history (
      id TEXT PRIMARY KEY,
      source_label TEXT NOT NULL,
      source_snapshot_id TEXT,
      safety_snapshot_id TEXT,
      org_id TEXT NOT NULL,
      branch_ids_json TEXT NOT NULL,
      modules_json TEXT NOT NULL,
      mode TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      status TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      inserted_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      deleted_count INTEGER NOT NULL DEFAULT 0,
      roles_restored INTEGER NOT NULL DEFAULT 0,
      restored_counts_json TEXT NOT NULL,
      error_message TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_restore_history_created
      ON restore_history (created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS backup_alerts (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL,
      category TEXT NOT NULL,
      org_id TEXT NOT NULL,
      message TEXT NOT NULL,
      details_json TEXT,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_by TEXT,
      acknowledged_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backup_alerts_created
      ON backup_alerts (created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS backup_settings (
      key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_execution_logs (
      id TEXT PRIMARY KEY,
      agent_key TEXT NOT NULL,
      org_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      provider_mode TEXT NOT NULL,
      model_name TEXT NOT NULL,
      estimated_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      error_summary TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_exec_logs_created
      ON ai_execution_logs (created_at_ms DESC);
  `);

  // Non-destructive additive migrations for existing backup_snapshots tables
  const existingCols = new Set(
    (db.prepare('PRAGMA table_info(backup_snapshots)').all() as { name: string }[]).map(
      (c) => c.name,
    ),
  );
  const migrations: [string, string][] = [
    ['org_id', "TEXT NOT NULL DEFAULT 'all'"],
    ['retention_tier', "TEXT NOT NULL DEFAULT 'manual'"],
    ['encrypted', 'INTEGER NOT NULL DEFAULT 0'],
    ['checksum_sha256', "TEXT NOT NULL DEFAULT ''"],
    ['ciphertext_sha256', "TEXT NOT NULL DEFAULT ''"],
    ['verified_at_ms', 'INTEGER'],
    ['verification_status', "TEXT NOT NULL DEFAULT 'pending'"],
    ['include_permissions', 'INTEGER NOT NULL DEFAULT 1'],
    ['storage_location', "TEXT NOT NULL DEFAULT 'vault'"],
  ];
  for (const [col, def] of migrations) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE backup_snapshots ADD COLUMN ${col} ${def}`);
    }
  }

  // Non-destructive backfill for pre-encryption legacy snapshot rows
  db.exec(`
    UPDATE backup_snapshots
    SET retention_tier = CASE
      WHEN trigger_type = 'pre_restore_safety' THEN 'safety'
      WHEN trigger_type IN ('daily', 'weekly', 'monthly', 'manual') THEN trigger_type
      ELSE 'manual'
    END
    WHERE encrypted = 0 AND retention_tier = 'manual' AND trigger_type != 'manual';

    UPDATE backup_snapshots
    SET storage_location = 'legacy',
        verification_status = CASE WHEN verification_status = 'pending' THEN 'legacy' ELSE verification_status END
    WHERE encrypted = 0 AND file_name LIKE '%.json';
  `);

  dbInstance = db;
  return db;
}

export function getLocalDataDir(): string {
  return DATA_DIR;
}

export function getLocalDbPath(): string {
  return DB_PATH;
}

export function loadRbacState<T>(key: string): T | null {
  try {
    const db = ensureDb();
    const stmt = db.prepare('SELECT payload_json FROM rbac_state WHERE key = ?');
    const row = stmt.get(key) as { payload_json?: string } | undefined;
    if (!row?.payload_json) return null;
    return JSON.parse(row.payload_json) as T;
  } catch (err) {
    console.warn(`[localDb] Failed to read rbac_state[${key}]:`, err);
    return null;
  }
}

export function saveRbacState(key: string, value: unknown): void {
  try {
    const db = ensureDb();
    const stmt = db.prepare(`
      INSERT INTO rbac_state (key, payload_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(key, JSON.stringify(value), Date.now());
  } catch (err) {
    console.warn(`[localDb] Failed to write rbac_state[${key}]:`, err);
  }
}

export function saveRbacBundle(entries: Record<string, unknown>): void {
  const db = ensureDb();
  const stmt = db.prepare(`
    INSERT INTO rbac_state (key, payload_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);
  const now = Date.now();
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const [key, value] of Object.entries(entries)) {
      stmt.run(key, JSON.stringify(value), now);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    console.warn('[localDb] Failed to write rbac_state bundle:', err);
  }
}

export function listLocalDocEntries<T = Record<string, unknown>>(
  collection: string,
): { id: string; data: T; updatedAt: number }[] {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return [];
  try {
    const db = ensureDb();
    const stmt = db.prepare(
      'SELECT doc_id, payload_json, updated_at FROM kv_collections WHERE collection = ? ORDER BY updated_at DESC LIMIT 5000',
    );
    const rows = stmt.all(collection) as { doc_id: string; payload_json: string; updated_at: number }[];
    const out: { id: string; data: T; updatedAt: number }[] = [];
    for (const r of rows) {
      try {
        out.push({
          id: r.doc_id,
          data: JSON.parse(r.payload_json) as T,
          updatedAt: Number(r.updated_at) || 0,
        });
      } catch {}
    }
    return out;
  } catch (err) {
    console.warn(`[localDb] Failed to list collection entries ${collection}:`, err);
    return [];
  }
}

export function listLocalDocs<T = Record<string, unknown>>(collection: string): T[] {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return [];
  try {
    const db = ensureDb();
    const stmt = db.prepare(
      'SELECT payload_json FROM kv_collections WHERE collection = ? ORDER BY updated_at DESC LIMIT 5000',
    );
    const rows = stmt.all(collection) as { payload_json: string }[];
    return rows
      .map((r) => {
        try {
          return JSON.parse(r.payload_json) as T;
        } catch {
          return null;
        }
      })
      .filter((x): x is T => x !== null);
  } catch (err) {
    console.warn(`[localDb] Failed to list collection ${collection}:`, err);
    return [];
  }
}

export function getLocalDoc<T = Record<string, unknown>>(
  collection: string,
  docId: string,
): T | null {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return null;
  try {
    const db = ensureDb();
    const stmt = db.prepare(
      'SELECT payload_json FROM kv_collections WHERE collection = ? AND doc_id = ?',
    );
    const row = stmt.get(collection, docId) as { payload_json?: string } | undefined;
    if (!row?.payload_json) return null;
    return JSON.parse(row.payload_json) as T;
  } catch {
    return null;
  }
}

export function upsertLocalDoc(collection: string, docId: string, payload: unknown): boolean {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return false;
  try {
    const db = ensureDb();
    const stmt = db.prepare(`
      INSERT INTO kv_collections (collection, doc_id, payload_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(collection, doc_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(collection, docId.slice(0, 160), JSON.stringify(payload), Date.now());
    return true;
  } catch (err) {
    console.warn(`[localDb] Failed to upsert ${collection}/${docId}:`, err);
    return false;
  }
}

export function deleteLocalDoc(collection: string, docId: string): boolean {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return false;
  try {
    const db = ensureDb();
    const stmt = db.prepare('DELETE FROM kv_collections WHERE collection = ? AND doc_id = ?');
    stmt.run(collection, docId);
    return true;
  } catch (err) {
    console.warn(`[localDb] Failed to delete ${collection}/${docId}:`, err);
    return false;
  }
}

export function replaceLocalCollection(
  collection: string,
  items: { id: string; data: unknown }[],
): boolean {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return false;
  const db = ensureDb();
  const delStmt = db.prepare('DELETE FROM kv_collections WHERE collection = ?');
  const insStmt = db.prepare(`
    INSERT INTO kv_collections (collection, doc_id, payload_json, updated_at)
    VALUES (?, ?, ?, ?)
  `);
  const now = Date.now();
  try {
    db.exec('BEGIN IMMEDIATE');
    delStmt.run(collection);
    for (const item of items.slice(0, 1000)) {
      insStmt.run(collection, item.id.slice(0, 160), JSON.stringify(item.data), now);
    }
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    console.warn(`[localDb] Failed to replace collection ${collection}:`, err);
    return false;
  }
}

export function getLocalDbStats(): {
  engine: 'sqlite';
  ready: boolean;
  fileSizeBytes: number;
  counts: Record<string, number>;
  rbacKeys: number;
} {
  try {
    const db = ensureDb();
    const countRows = db
      .prepare('SELECT collection, COUNT(*) as cnt FROM kv_collections GROUP BY collection')
      .all() as { collection: string; cnt: number }[];
    const counts: Record<string, number> = {};
    for (const row of countRows) {
      counts[row.collection] = Number(row.cnt) || 0;
    }
    const rbacRow = db.prepare('SELECT COUNT(*) as cnt FROM rbac_state').get() as
      | { cnt?: number }
      | undefined;
    const fileSizeBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    return {
      engine: 'sqlite',
      ready: true,
      fileSizeBytes,
      counts,
      rbacKeys: Number(rbacRow?.cnt) || 0,
    };
  } catch {
    return {
      engine: 'sqlite',
      ready: false,
      fileSizeBytes: 0,
      counts: {},
      rbacKeys: 0,
    };
  }
}

export function mergeLocalCollection(
  collection: string,
  items: { id: string; data: unknown }[],
): boolean {
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) return false;
  const db = ensureDb();
  const stmt = db.prepare(`
    INSERT INTO kv_collections (collection, doc_id, payload_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, doc_id) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);
  const now = Date.now();
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const item of items.slice(0, 1000)) {
      stmt.run(collection, item.id.slice(0, 160), JSON.stringify(item.data), now);
    }
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    console.warn(`[localDb] Failed to merge collection ${collection}:`, err);
    return false;
  }
}

export function exportConsistentSqliteSnapshot(targetFilePath: string): boolean {
  try {
    const db = ensureDb();
    const escaped = targetFilePath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    return true;
  } catch (err) {
    console.warn('[localDb] Failed to export consistent SQLite snapshot:', err);
    return false;
  }
}

export function checkSqliteIntegrity(): { ok: boolean; detail: string } {
  try {
    const db = ensureDb();
    const row = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    const detail = row?.integrity_check || 'unknown';
    return { ok: detail === 'ok', detail };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'Integrity check error' };
  }
}

export interface AtomicRestoreOperation {
  collection: string;
  mode: 'merge' | 'replace';
  items: { id: string; data: unknown }[];
  deleteIds?: string[];
}

export interface AtomicRestoreResult {
  ok: boolean;
  inserted: number;
  updated: number;
  deleted: number;
  restoredCounts: Record<string, number>;
  error?: string;
}

export function runAtomicRestoreTransaction(
  operations: AtomicRestoreOperation[],
  options?: { beforeCommitHook?: () => void },
): AtomicRestoreResult {
  const db = ensureDb();
  const findStmt = db.prepare(
    'SELECT 1 as found FROM kv_collections WHERE collection = ? AND doc_id = ?',
  );
  const upsertStmt = db.prepare(`
    INSERT INTO kv_collections (collection, doc_id, payload_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, doc_id) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);
  const deleteOneStmt = db.prepare(
    'DELETE FROM kv_collections WHERE collection = ? AND doc_id = ?',
  );
  const deleteAllStmt = db.prepare('DELETE FROM kv_collections WHERE collection = ?');
  const countCollectionStmt = db.prepare(
    'SELECT COUNT(*) as cnt FROM kv_collections WHERE collection = ?',
  );

  const now = Date.now();
  let inserted = 0;
  let updated = 0;
  let deleted = 0;
  const restoredCounts: Record<string, number> = {};

  try {
    db.exec('BEGIN IMMEDIATE');
    for (const op of operations) {
      if (!ALLOWED_LOCAL_COLLECTIONS.has(op.collection)) {
        throw new Error(`Unsupported collection "${op.collection}".`);
      }

      if (op.mode === 'replace') {
        if (Array.isArray(op.deleteIds)) {
          for (const delId of op.deleteIds) {
            const exists = findStmt.get(op.collection, delId);
            if (exists) {
              deleteOneStmt.run(op.collection, delId);
              deleted++;
            }
          }
        } else {
          const cntRow = countCollectionStmt.get(op.collection) as { cnt?: number } | undefined;
          deleted += Number(cntRow?.cnt) || 0;
          deleteAllStmt.run(op.collection);
        }
      }

      for (const item of op.items.slice(0, 5000)) {
        const cleanId = item.id.slice(0, 160);
        const existed = op.mode === 'merge' ? Boolean(findStmt.get(op.collection, cleanId)) : false;
        upsertStmt.run(op.collection, cleanId, JSON.stringify(item.data), now);
        if (existed) {
          updated++;
        } else {
          inserted++;
        }
      }
      restoredCounts[op.collection] = op.items.length;
    }

    if (options?.beforeCommitHook) {
      options.beforeCommitHook();
    }

    db.exec('COMMIT');
    return { ok: true, inserted, updated, deleted, restoredCounts };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    return {
      ok: false,
      inserted: 0,
      updated: 0,
      deleted: 0,
      restoredCounts: {},
      error: err instanceof Error ? err.message : 'Transactional restore rolled back.',
    };
  }
}

export type BackupTriggerType = 'daily' | 'weekly' | 'monthly' | 'manual' | 'pre_restore_safety';
export type BackupRetentionTier = 'daily' | 'weekly' | 'monthly' | 'manual' | 'safety';

export interface BackupSnapshotMeta {
  id: string;
  label: string;
  triggerType: BackupTriggerType;
  retentionTier: BackupRetentionTier;
  orgId: string; // 'all' or specific restaurantId
  createdAtMs: number;
  branchIds: string[];
  modules: string[];
  includeRoles: boolean;
  includePermissions: boolean;
  recordCount: number;
  fileSizeBytes: number;
  fileName: string;
  formatVersion: string;
  encrypted: boolean;
  checksumSha256: string;
  ciphertextSha256: string;
  verifiedAtMs: number | null;
  verificationStatus: 'verified' | 'corrupted' | 'pending' | 'legacy';
  storageLocation: string;
}

export function saveSnapshotMeta(meta: BackupSnapshotMeta): void {
  const db = ensureDb();
  const stmt = db.prepare(`
    INSERT INTO backup_snapshots (
      id, label, trigger_type, retention_tier, org_id, created_at_ms, branch_ids_json,
      modules_json, include_roles, include_permissions, record_count, file_size_bytes,
      file_name, format_version, encrypted, checksum_sha256, ciphertext_sha256,
      verified_at_ms, verification_status, storage_location
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      retention_tier = excluded.retention_tier,
      org_id = excluded.org_id,
      file_size_bytes = excluded.file_size_bytes,
      record_count = excluded.record_count,
      encrypted = excluded.encrypted,
      checksum_sha256 = excluded.checksum_sha256,
      ciphertext_sha256 = excluded.ciphertext_sha256,
      verified_at_ms = excluded.verified_at_ms,
      verification_status = excluded.verification_status,
      storage_location = excluded.storage_location
  `);
  stmt.run(
    meta.id,
    meta.label.slice(0, 120),
    meta.triggerType,
    meta.retentionTier,
    meta.orgId || 'all',
    meta.createdAtMs,
    JSON.stringify(meta.branchIds),
    JSON.stringify(meta.modules),
    meta.includeRoles ? 1 : 0,
    meta.includePermissions ? 1 : 0,
    meta.recordCount,
    meta.fileSizeBytes,
    meta.fileName,
    meta.formatVersion,
    meta.encrypted ? 1 : 0,
    meta.checksumSha256 || '',
    meta.ciphertextSha256 || '',
    meta.verifiedAtMs ?? null,
    meta.verificationStatus || 'pending',
    meta.storageLocation || 'vault',
  );
}

export function updateSnapshotVerification(
  id: string,
  status: 'verified' | 'corrupted' | 'pending' | 'legacy',
  verifiedAtMs: number,
): void {
  const db = ensureDb();
  db.prepare(
    'UPDATE backup_snapshots SET verification_status = ?, verified_at_ms = ? WHERE id = ?',
  ).run(status, verifiedAtMs, id);
}

function normalizeTriggerType(raw: unknown): BackupTriggerType {
  if (
    raw === 'daily' ||
    raw === 'weekly' ||
    raw === 'monthly' ||
    raw === 'manual' ||
    raw === 'pre_restore_safety'
  ) {
    return raw;
  }
  return 'manual';
}

function normalizeRetentionTier(raw: unknown, trigger: BackupTriggerType): BackupRetentionTier {
  if (
    raw === 'daily' ||
    raw === 'weekly' ||
    raw === 'monthly' ||
    raw === 'manual' ||
    raw === 'safety'
  ) {
    return raw;
  }
  if (trigger === 'pre_restore_safety') return 'safety';
  return trigger;
}

function mapSnapshotRow(row: Record<string, unknown>): BackupSnapshotMeta {
  let branchIds: string[] = [];
  let modules: string[] = [];
  try {
    branchIds = JSON.parse(String(row.branch_ids_json || '[]')) as string[];
  } catch {}
  try {
    modules = JSON.parse(String(row.modules_json || '[]')) as string[];
  } catch {}
  const triggerType = normalizeTriggerType(row.trigger_type);
  const rawVerStatus = String(row.verification_status || 'pending');
  const verificationStatus: BackupSnapshotMeta['verificationStatus'] =
    rawVerStatus === 'verified' ||
    rawVerStatus === 'corrupted' ||
    rawVerStatus === 'legacy'
      ? rawVerStatus
      : 'pending';
  return {
    id: String(row.id),
    label: String(row.label),
    triggerType,
    retentionTier: normalizeRetentionTier(row.retention_tier, triggerType),
    orgId: String(row.org_id || 'all'),
    createdAtMs: Number(row.created_at_ms) || 0,
    branchIds: Array.isArray(branchIds) ? branchIds : [],
    modules: Array.isArray(modules) ? modules : [],
    includeRoles: Boolean(row.include_roles),
    includePermissions: row.include_permissions === undefined ? true : Boolean(row.include_permissions),
    recordCount: Number(row.record_count) || 0,
    fileSizeBytes: Number(row.file_size_bytes) || 0,
    fileName: String(row.file_name),
    formatVersion: String(row.format_version || 'dineflow-local-backup-v1'),
    encrypted: Boolean(row.encrypted),
    checksumSha256: String(row.checksum_sha256 || ''),
    ciphertextSha256: String(row.ciphertext_sha256 || ''),
    verifiedAtMs: row.verified_at_ms ? Number(row.verified_at_ms) : null,
    verificationStatus,
    storageLocation: String(row.storage_location || 'vault'),
  };
}

export function listSnapshotMeta(limitCount = 120): BackupSnapshotMeta[] {
  try {
    const db = ensureDb();
    const stmt = db.prepare(
      'SELECT * FROM backup_snapshots ORDER BY created_at_ms DESC LIMIT ?',
    );
    const rows = stmt.all(Math.max(1, Math.min(500, limitCount))) as Record<string, unknown>[];
    return rows.map(mapSnapshotRow);
  } catch {
    return [];
  }
}

export function getSnapshotMeta(id: string): BackupSnapshotMeta | null {
  try {
    const db = ensureDb();
    const stmt = db.prepare('SELECT * FROM backup_snapshots WHERE id = ?');
    const row = stmt.get(id) as Record<string, unknown> | undefined;
    return row ? mapSnapshotRow(row) : null;
  } catch {
    return null;
  }
}

export function deleteSnapshotMeta(id: string): boolean {
  try {
    const db = ensureDb();
    db.prepare('DELETE FROM backup_snapshots WHERE id = ?').run(id);
    return true;
  } catch {
    return false;
  }
}

export interface RestoreHistoryEntry {
  id: string;
  sourceLabel: string;
  sourceSnapshotId: string | null;
  safetySnapshotId: string | null;
  orgId: string;
  branchIds: string[];
  modules: string[];
  mode: 'merge' | 'replace';
  actorUserId: string;
  actorEmail: string;
  status: 'verified' | 'rolled_back' | 'failed';
  verified: boolean;
  insertedCount: number;
  updatedCount: number;
  deletedCount: number;
  rolesRestored: number;
  restoredCounts: Record<string, number>;
  errorMessage: string | null;
  createdAtMs: number;
}

export function saveRestoreHistory(entry: RestoreHistoryEntry): void {
  const db = ensureDb();
  db.prepare(`
    INSERT INTO restore_history (
      id, source_label, source_snapshot_id, safety_snapshot_id, org_id,
      branch_ids_json, modules_json, mode, actor_user_id, actor_email,
      status, verified, inserted_count, updated_count, deleted_count,
      roles_restored, restored_counts_json, error_message, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.id,
    entry.sourceLabel.slice(0, 160),
    entry.sourceSnapshotId,
    entry.safetySnapshotId,
    entry.orgId,
    JSON.stringify(entry.branchIds),
    JSON.stringify(entry.modules),
    entry.mode,
    entry.actorUserId,
    entry.actorEmail,
    entry.status,
    entry.verified ? 1 : 0,
    entry.insertedCount,
    entry.updatedCount,
    entry.deletedCount,
    entry.rolesRestored,
    JSON.stringify(entry.restoredCounts),
    entry.errorMessage ? entry.errorMessage.slice(0, 500) : null,
    entry.createdAtMs,
  );
}

export function listRestoreHistory(limitCount = 50, orgFilter?: string): RestoreHistoryEntry[] {
  try {
    const db = ensureDb();
    const limit = Math.max(1, Math.min(200, limitCount));
    const rows = orgFilter && orgFilter !== 'all'
      ? (db
          .prepare('SELECT * FROM restore_history WHERE org_id = ? ORDER BY created_at_ms DESC LIMIT ?')
          .all(orgFilter, limit) as Record<string, unknown>[])
      : (db
          .prepare('SELECT * FROM restore_history ORDER BY created_at_ms DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((row) => ({
      id: String(row.id),
      sourceLabel: String(row.source_label),
      sourceSnapshotId: row.source_snapshot_id ? String(row.source_snapshot_id) : null,
      safetySnapshotId: row.safety_snapshot_id ? String(row.safety_snapshot_id) : null,
      orgId: String(row.org_id || 'all'),
      branchIds: JSON.parse(String(row.branch_ids_json || '[]')) as string[],
      modules: JSON.parse(String(row.modules_json || '[]')) as string[],
      mode: row.mode === 'replace' ? 'replace' : 'merge',
      actorUserId: String(row.actor_user_id),
      actorEmail: String(row.actor_email),
      status:
        row.status === 'verified' || row.status === 'rolled_back' ? row.status : 'failed',
      verified: Boolean(row.verified),
      insertedCount: Number(row.inserted_count) || 0,
      updatedCount: Number(row.updated_count) || 0,
      deletedCount: Number(row.deleted_count) || 0,
      rolesRestored: Number(row.roles_restored) || 0,
      restoredCounts: JSON.parse(String(row.restored_counts_json || '{}')) as Record<string, number>,
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAtMs: Number(row.created_at_ms) || 0,
    }));
  } catch {
    return [];
  }
}

export interface BackupAlertEntry {
  id: string;
  severity: 'error' | 'warning' | 'info';
  category: 'scheduled_backup' | 'integrity' | 'restore_failure' | 'security';
  orgId: string;
  message: string;
  details: Record<string, unknown> | null;
  acknowledged: boolean;
  acknowledgedBy: string | null;
  acknowledgedAtMs: number | null;
  createdAtMs: number;
}

export function createBackupAlert(entry: Omit<BackupAlertEntry, 'acknowledged' | 'acknowledgedBy' | 'acknowledgedAtMs'>): BackupAlertEntry {
  const db = ensureDb();
  db.prepare(`
    INSERT INTO backup_alerts (
      id, severity, category, org_id, message, details_json, acknowledged, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    entry.id,
    entry.severity,
    entry.category,
    entry.orgId,
    entry.message.slice(0, 400),
    entry.details ? JSON.stringify(entry.details) : null,
    entry.createdAtMs,
  );
  return {
    ...entry,
    acknowledged: false,
    acknowledgedBy: null,
    acknowledgedAtMs: null,
  };
}

export function listBackupAlerts(limitCount = 50, orgFilter?: string): BackupAlertEntry[] {
  try {
    const db = ensureDb();
    const limit = Math.max(1, Math.min(200, limitCount));
    const rows = orgFilter && orgFilter !== 'all'
      ? (db
          .prepare('SELECT * FROM backup_alerts WHERE org_id = ? OR org_id = \'all\' ORDER BY created_at_ms DESC LIMIT ?')
          .all(orgFilter, limit) as Record<string, unknown>[])
      : (db
          .prepare('SELECT * FROM backup_alerts ORDER BY created_at_ms DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((row) => ({
      id: String(row.id),
      severity: row.severity === 'error' || row.severity === 'warning' ? row.severity : 'info',
      category:
        row.category === 'scheduled_backup' ||
        row.category === 'integrity' ||
        row.category === 'restore_failure'
          ? row.category
          : 'security',
      orgId: String(row.org_id || 'all'),
      message: String(row.message),
      details: row.details_json ? (JSON.parse(String(row.details_json)) as Record<string, unknown>) : null,
      acknowledged: Boolean(row.acknowledged),
      acknowledgedBy: row.acknowledged_by ? String(row.acknowledged_by) : null,
      acknowledgedAtMs: row.acknowledged_at_ms ? Number(row.acknowledged_at_ms) : null,
      createdAtMs: Number(row.created_at_ms) || 0,
    }));
  } catch {
    return [];
  }
}

export function acknowledgeBackupAlert(id: string, actorEmail: string): boolean {
  try {
    const db = ensureDb();
    const res = db
      .prepare('UPDATE backup_alerts SET acknowledged = 1, acknowledged_by = ?, acknowledged_at_ms = ? WHERE id = ?')
      .run(actorEmail.slice(0, 160), Date.now(), id);
    return Number(res.changes) > 0;
  } catch {
    return false;
  }
}

export function loadBackupSetting<T>(key: string): T | null {
  try {
    const db = ensureDb();
    const row = db
      .prepare('SELECT payload_json FROM backup_settings WHERE key = ?')
      .get(key) as { payload_json?: string } | undefined;
    return row?.payload_json ? (JSON.parse(row.payload_json) as T) : null;
  } catch {
    return null;
  }
}

export function saveBackupSetting(key: string, value: unknown): void {
  const db = ensureDb();
  db.prepare(`
    INSERT INTO backup_settings (key, payload_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), Date.now());
}

export interface AiExecutionLogEntry {
  id: string;
  agentKey: string;
  orgId: string;
  branchId: string;
  actorId: string;
  actorRole: string;
  providerMode: 'gemini' | 'local_analytics';
  modelName: string;
  estimatedTokens: number;
  latencyMs: number;
  status: 'ok' | 'blocked' | 'error';
  errorSummary?: string;
  createdAtMs: number;
}

export function recordAiExecutionLog(entry: AiExecutionLogEntry): void {
  try {
    const db = ensureDb();
    db.prepare(`
      INSERT INTO ai_execution_logs (
        id, agent_key, org_id, branch_id, actor_id, actor_role,
        provider_mode, model_name, estimated_tokens, latency_ms,
        status, error_summary, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id.slice(0, 120),
      entry.agentKey.slice(0, 64),
      (entry.orgId || 'all').slice(0, 120),
      (entry.branchId || 'all').slice(0, 120),
      (entry.actorId || 'anonymous').slice(0, 120),
      (entry.actorRole || 'customer').slice(0, 40),
      entry.providerMode,
      entry.modelName.slice(0, 64),
      Math.max(0, Math.round(entry.estimatedTokens)),
      Math.max(0, Math.round(entry.latencyMs)),
      entry.status,
      entry.errorSummary ? entry.errorSummary.slice(0, 240) : null,
      entry.createdAtMs,
    );
    // Keep table bounded to last 500 execution rows
    db.prepare(`
      DELETE FROM ai_execution_logs
      WHERE id NOT IN (
        SELECT id FROM ai_execution_logs ORDER BY created_at_ms DESC LIMIT 500
      )
    `).run();
  } catch {
    // Logging must never crash primary restaurant operations
  }
}

export function listAiExecutionLogs(limit = 100, orgId?: string): AiExecutionLogEntry[] {
  try {
    const db = ensureDb();
    const safeLimit = Math.max(1, Math.min(250, Math.round(limit)));
    const rows =
      orgId && orgId !== 'all'
        ? (db
            .prepare(
              'SELECT * FROM ai_execution_logs WHERE org_id = ? ORDER BY created_at_ms DESC LIMIT ?',
            )
            .all(orgId, safeLimit) as Record<string, unknown>[])
        : (db
            .prepare('SELECT * FROM ai_execution_logs ORDER BY created_at_ms DESC LIMIT ?')
            .all(safeLimit) as Record<string, unknown>[]);
    return rows.map((row) => ({
      id: String(row.id),
      agentKey: String(row.agent_key),
      orgId: String(row.org_id),
      branchId: String(row.branch_id),
      actorId: String(row.actor_id),
      actorRole: String(row.actor_role),
      providerMode: String(row.provider_mode) === 'gemini' ? 'gemini' : 'local_analytics',
      modelName: String(row.model_name),
      estimatedTokens: Number(row.estimated_tokens) || 0,
      latencyMs: Number(row.latency_ms) || 0,
      status:
        String(row.status) === 'blocked' || String(row.status) === 'error'
          ? (String(row.status) as 'blocked' | 'error')
          : 'ok',
      errorSummary: row.error_summary ? String(row.error_summary) : undefined,
      createdAtMs: Number(row.created_at_ms) || 0,
    }));
  } catch {
    return [];
  }
}

export function getAiUsageSummary(orgId?: string): {
  totalCalls: number;
  geminiCalls: number;
  localFallbackCalls: number;
  blockedCalls: number;
  errorCalls: number;
  totalEstimatedTokens: number;
  avgLatencyMs: number;
  byAgent: Record<string, number>;
} {
  const logs = listAiExecutionLogs(250, orgId);
  let geminiCalls = 0;
  let localFallbackCalls = 0;
  let blockedCalls = 0;
  let errorCalls = 0;
  let totalEstimatedTokens = 0;
  let latencySum = 0;
  const byAgent: Record<string, number> = {};
  for (const log of logs) {
    byAgent[log.agentKey] = (byAgent[log.agentKey] || 0) + 1;
    if (log.providerMode === 'gemini') geminiCalls++;
    else localFallbackCalls++;
    if (log.status === 'blocked') blockedCalls++;
    if (log.status === 'error') errorCalls++;
    totalEstimatedTokens += log.estimatedTokens;
    latencySum += log.latencyMs;
  }
  return {
    totalCalls: logs.length,
    geminiCalls,
    localFallbackCalls,
    blockedCalls,
    errorCalls,
    totalEstimatedTokens,
    avgLatencyMs: logs.length > 0 ? Math.round(latencySum / logs.length) : 0,
    byAgent,
  };
}

export function getLocalDbHandle(): DatabaseSync {
  return ensureDb();
}

export function closeLocalDb(): void {
  if (!dbInstance) return;
  try {
    dbInstance.close();
  } catch {}
  dbInstance = null;
}
