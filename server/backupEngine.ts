import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import type { RbacSnapshot } from '../src/lib/rbacCatalog.ts';
import {
  checkSqliteIntegrity,
  createBackupAlert,
  deleteSnapshotMeta,
  exportConsistentSqliteSnapshot,
  getLocalDataDir,
  getLocalDbPath,
  getSnapshotMeta,
  listBackupAlerts,
  listLocalDocEntries,
  listRestoreHistory,
  listSnapshotMeta,
  loadBackupSetting,
  runAtomicRestoreTransaction,
  saveBackupSetting,
  saveRestoreHistory,
  saveSnapshotMeta,
  updateSnapshotVerification,
  type AtomicRestoreOperation,
  type BackupRetentionTier,
  type BackupSnapshotMeta,
  type BackupTriggerType,
} from './localDb.ts';

export const BACKUP_FORMAT_VERSION = 'dineflow-local-backup-v2';
export const LEGACY_FORMAT_VERSION = 'dineflow-local-backup-v1';
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,100}$/;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB hard ceiling
const MAX_OBJECT_DEPTH = 12;
const ENCRYPTED_MAGIC = 'DFENC1';
const DOWNLOAD_TOKEN_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const ALL_BACKUP_MODULES = [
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
] as const;

export type BackupModuleKey = (typeof ALL_BACKUP_MODULES)[number];

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /^(password|passwordhash|passwordsalt|salt|token|refreshtoken|accesstoken|idtoken|sessionsecret|sessiontoken|secret|apikey|privatekey|credentialversion|authsecret|signingsecret)$/i;

export interface RetentionPolicy {
  daily: number;
  weekly: number;
  monthly: number;
  manual: number;
  safety: number;
  scheduledHourUtc: number;
  weeklyDayUtc: number; // 0 = Sunday
  monthlyDayUtc: number; // 1..28
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  daily: 14,
  weekly: 8,
  monthly: 12,
  manual: 30,
  safety: 10,
  scheduledHourUtc: 2,
  weeklyDayUtc: 0,
  monthlyDayUtc: 1,
};

export interface BackupRbacSection {
  roles: RbacSnapshot['roles'];
  role_permissions: RbacSnapshot['role_permissions'];
  user_roles?: RbacSnapshot['user_roles'];
  branch_assignments?: RbacSnapshot['branch_assignments'];
}

export interface BackupPayload {
  format: typeof BACKUP_FORMAT_VERSION | typeof LEGACY_FORMAT_VERSION;
  exportedAt: string;
  scope: {
    orgId: string; // 'all' or specific restaurantId
    branchIds: string[]; // empty means all branches in org
    modules: BackupModuleKey[];
    includeRoles: boolean;
    includePermissions: boolean;
  };
  collections: Partial<Record<BackupModuleKey, Record<string, unknown>[]>>;
  rbac?: BackupRbacSection;
  integrity?: {
    checksumSha256: string;
    totalRecords: number;
  };
}

export interface RelationshipIssue {
  severity: 'error' | 'warning';
  module: BackupModuleKey;
  recordId: string;
  field: string;
  message: string;
}

export interface ModuleRestorePlan {
  module: BackupModuleKey;
  count: number;
  willInsert: number;
  willUpdate: number;
  willDelete: number;
  duplicateIdsInBackup: number;
}

export interface RestorePreviewSummary {
  valid: boolean;
  format: string;
  exportedAt: string | null;
  sourceOrgId: string;
  targetOrgId: string;
  totalRecords: number;
  modules: ModuleRestorePlan[];
  detectedOrgIds: string[];
  detectedBranchIds: string[];
  includesRoles: boolean;
  includesPermissions: boolean;
  roleCount: number;
  permissionCount: number;
  duplicateCount: number;
  securityBlocked: boolean;
  strippedSecretFields: number;
  relationshipIssues: RelationshipIssue[];
  warnings: string[];
}

export interface SignedDownloadClaims {
  v: 1;
  kind: 'snapshot' | 'export';
  snapshotId?: string;
  orgId: string;
  branchIds: string[];
  modules: BackupModuleKey[];
  includeRoles: boolean;
  includePermissions: boolean;
  format: 'json' | 'csv' | 'zip' | 'sqlite';
  actorUserId: string;
  exp: number;
}

// Separate volatile secret fallback for signed download links (never written to repo)
const ephemeralDownloadSecret = crypto.randomBytes(32);

function getDownloadSigningKey(): Buffer {
  const envVal = process.env.BACKUP_DOWNLOAD_SECRET?.trim();
  if (envVal && envVal.length >= 16) {
    return crypto.createHash('sha256').update(envVal).digest();
  }
  return ephemeralDownloadSecret;
}

// Separate backup vault directory outside production DB directory
export function getBackupVaultDir(): string {
  const envDir = process.env.BACKUP_STORAGE_DIR?.trim();
  const dir = envDir
    ? path.resolve(envDir)
    : path.resolve(path.dirname(getLocalDataDir()), 'backups-vault');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getLegacyBackupsDir(): string {
  return path.join(getLocalDataDir(), 'backups');
}

function getVaultEncryptionKey(): Buffer {
  const envKey = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      return Buffer.from(envKey, 'hex');
    }
    return crypto.scryptSync(envKey, 'fyntric-backup-vault-v2', 32);
  }
  const keyPath = path.join(getBackupVaultDir(), '.vault-key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyPath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Fallback if filesystem ignores mode
    fs.writeFileSync(keyPath, generated.toString('hex'), 'utf8');
  }
  return generated;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encryptPayloadString(plaintext: string): {
  envelope: string;
  plaintextSha256: string;
  ciphertextSha256: string;
} {
  const key = getVaultEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const plaintextSha256 = sha256Hex(plaintext);
  const ciphertextSha256 = sha256Hex(encrypted);
  const envelopeObj = {
    magic: ENCRYPTED_MAGIC,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: authTag.toString('base64'),
    plaintextSha256,
    ciphertextSha256,
    data: encrypted.toString('base64'),
  };
  return {
    envelope: JSON.stringify(envelopeObj),
    plaintextSha256,
    ciphertextSha256,
  };
}

function decryptPayloadEnvelope(rawEnvelope: string): {
  ok: boolean;
  plaintext?: string;
  plaintextSha256?: string;
  ciphertextSha256?: string;
  error?: string;
} {
  try {
    const parsed = JSON.parse(rawEnvelope) as {
      magic?: string;
      alg?: string;
      iv?: string;
      tag?: string;
      plaintextSha256?: string;
      ciphertextSha256?: string;
      data?: string;
    };
    if (parsed.magic !== ENCRYPTED_MAGIC || parsed.alg !== 'aes-256-gcm') {
      return { ok: false, error: 'Unrecognized encrypted backup envelope format.' };
    }
    if (!parsed.iv || !parsed.tag || !parsed.data) {
      return { ok: false, error: 'Encrypted backup envelope is incomplete.' };
    }
    const encrypted = Buffer.from(parsed.data, 'base64');
    const actualCipherHash = sha256Hex(encrypted);
    if (parsed.ciphertextSha256 && actualCipherHash !== parsed.ciphertextSha256) {
      return { ok: false, error: 'Ciphertext checksum mismatch — backup file may be corrupted.' };
    }
    const key = getVaultEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const actualPlainHash = sha256Hex(decrypted);
    if (parsed.plaintextSha256 && actualPlainHash !== parsed.plaintextSha256) {
      return { ok: false, error: 'Plaintext integrity checksum mismatch.' };
    }
    return {
      ok: true,
      plaintext: decrypted,
      plaintextSha256: actualPlainHash,
      ciphertextSha256: actualCipherHash,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Decryption failed: ${err.message}`
          : 'Failed to decrypt backup file.',
    };
  }
}

function safeVaultFilePath(fileName: string, storageLocation = 'vault'): string | null {
  const clean = path.basename(fileName);
  if (!/^[a-zA-Z0-9_.-]+\.(json|enc)$/.test(clean)) return null;
  const baseDir =
    storageLocation === 'legacy'
      ? path.resolve(getLegacyBackupsDir())
      : path.resolve(getBackupVaultDir());
  const full = path.resolve(baseDir, clean);
  if (!full.startsWith(baseDir + path.sep)) return null;
  return full;
}

export function getRetentionPolicy(): RetentionPolicy {
  const stored = loadBackupSetting<Partial<RetentionPolicy>>('retention_policy');
  return {
    daily: Math.max(1, Math.min(90, Number(stored?.daily) || DEFAULT_RETENTION_POLICY.daily)),
    weekly: Math.max(1, Math.min(52, Number(stored?.weekly) || DEFAULT_RETENTION_POLICY.weekly)),
    monthly: Math.max(1, Math.min(36, Number(stored?.monthly) || DEFAULT_RETENTION_POLICY.monthly)),
    manual: Math.max(1, Math.min(100, Number(stored?.manual) || DEFAULT_RETENTION_POLICY.manual)),
    safety: Math.max(2, Math.min(30, Number(stored?.safety) || DEFAULT_RETENTION_POLICY.safety)),
    scheduledHourUtc: Math.max(
      0,
      Math.min(23, Number.isFinite(Number(stored?.scheduledHourUtc)) ? Number(stored?.scheduledHourUtc) : DEFAULT_RETENTION_POLICY.scheduledHourUtc),
    ),
    weeklyDayUtc: Math.max(
      0,
      Math.min(6, Number.isFinite(Number(stored?.weeklyDayUtc)) ? Number(stored?.weeklyDayUtc) : DEFAULT_RETENTION_POLICY.weeklyDayUtc),
    ),
    monthlyDayUtc: Math.max(
      1,
      Math.min(28, Number.isFinite(Number(stored?.monthlyDayUtc)) ? Number(stored?.monthlyDayUtc) : DEFAULT_RETENTION_POLICY.monthlyDayUtc),
    ),
  };
}

export function saveRetentionPolicy(patch: Partial<RetentionPolicy>): RetentionPolicy {
  const current = getRetentionPolicy();
  const next: RetentionPolicy = {
    daily: Math.max(1, Math.min(90, Number(patch.daily ?? current.daily) || current.daily)),
    weekly: Math.max(1, Math.min(52, Number(patch.weekly ?? current.weekly) || current.weekly)),
    monthly: Math.max(1, Math.min(36, Number(patch.monthly ?? current.monthly) || current.monthly)),
    manual: Math.max(1, Math.min(100, Number(patch.manual ?? current.manual) || current.manual)),
    safety: Math.max(2, Math.min(30, Number(patch.safety ?? current.safety) || current.safety)),
    scheduledHourUtc: Math.max(
      0,
      Math.min(23, Number.isFinite(Number(patch.scheduledHourUtc)) ? Number(patch.scheduledHourUtc) : current.scheduledHourUtc),
    ),
    weeklyDayUtc: Math.max(
      0,
      Math.min(6, Number.isFinite(Number(patch.weeklyDayUtc)) ? Number(patch.weeklyDayUtc) : current.weeklyDayUtc),
    ),
    monthlyDayUtc: Math.max(
      1,
      Math.min(28, Number.isFinite(Number(patch.monthlyDayUtc)) ? Number(patch.monthlyDayUtc) : current.monthlyDayUtc),
    ),
  };
  saveBackupSetting('retention_policy', next);
  return next;
}

export function sanitizeAndInspectValue(
  value: unknown,
  depth = 0,
): { clean: unknown; blockedProto: boolean; strippedSecrets: number; tooDeep: boolean } {
  if (depth > MAX_OBJECT_DEPTH) {
    return { clean: null, blockedProto: false, strippedSecrets: 0, tooDeep: true };
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return { clean: value, blockedProto: false, strippedSecrets: 0, tooDeep: false };
  }
  if (Array.isArray(value)) {
    let blockedProto = false;
    let strippedSecrets = 0;
    let tooDeep = false;
    const cleanArr: unknown[] = [];
    for (const item of value) {
      const res = sanitizeAndInspectValue(item, depth + 1);
      if (res.blockedProto) blockedProto = true;
      if (res.tooDeep) tooDeep = true;
      strippedSecrets += res.strippedSecrets;
      cleanArr.push(res.clean);
    }
    return { clean: cleanArr, blockedProto, strippedSecrets, tooDeep };
  }
  let blockedProto = false;
  let strippedSecrets = 0;
  let tooDeep = false;
  const cleanObj: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      blockedProto = true;
      continue;
    }
    if (SENSITIVE_KEY_RE.test(key)) {
      strippedSecrets++;
      continue;
    }
    const res = sanitizeAndInspectValue((value as Record<string, unknown>)[key], depth + 1);
    if (res.blockedProto) blockedProto = true;
    if (res.tooDeep) tooDeep = true;
    strippedSecrets += res.strippedSecrets;
    cleanObj[key] = res.clean;
  }
  return { clean: cleanObj, blockedProto, strippedSecrets, tooDeep };
}

export function resolveDocIdForBackup(
  collection: string,
  item: Record<string, unknown>,
  idx: number,
  orgId?: string,
): string {
  if (collection === 'advanced') {
    if (typeof item.restaurantId === 'string' && item.restaurantId && orgId && orgId !== 'all') {
      return `org-${item.restaurantId}`;
    }
    return typeof item.id === 'string' && item.id ? item.id : 'default';
  }
  if (collection === 'restaurants' && typeof item.restaurantId === 'string' && item.restaurantId) {
    return item.restaurantId;
  }
  if (typeof item.id === 'string' && item.id) return item.id;
  return `${collection}-${idx + 1}`;
}

export function normalizeModulesList(raw?: string[]): BackupModuleKey[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...ALL_BACKUP_MODULES];
  const validSet = new Set<string>(ALL_BACKUP_MODULES);
  const filtered = Array.from(new Set(raw.filter((m): m is BackupModuleKey => validSet.has(m))));
  return filtered.length > 0 ? filtered : [...ALL_BACKUP_MODULES];
}

export function sanitizeRbacSection(
  snapshot: RbacSnapshot | null | undefined,
  options: { orgId: string; includeRoles: boolean; includePermissions: boolean },
): BackupRbacSection | undefined {
  if (!snapshot || (!options.includeRoles && !options.includePermissions)) return undefined;
  const filterByOrg = options.orgId !== 'all';
  const filteredRoles = snapshot.roles.filter((r) =>
    filterByOrg ? r.restaurantId === options.orgId || r.restaurantId === 'global' : true,
  );
  const roleIdSet = new Set(filteredRoles.map((r) => r.id));

  return {
    roles: options.includeRoles
      ? filteredRoles.map((r) => ({
          id: r.id,
          name: r.name,
          slug: r.slug,
          description: r.description,
          isSystem: r.isSystem,
          isSuperAdmin: r.isSuperAdmin,
          restaurantId: r.restaurantId,
          createdAt: r.createdAt,
        }))
      : [],
    role_permissions: options.includePermissions
      ? snapshot.role_permissions
          .filter((rp) => roleIdSet.has(rp.roleId))
          .map((rp) => ({
            roleId: rp.roleId,
            permissionKey: rp.permissionKey,
          }))
      : [],
    user_roles: options.includeRoles
      ? snapshot.user_roles
          .filter((ur) => roleIdSet.has(ur.roleId))
          .map((ur) => ({
            userId: ur.userId,
            roleId: ur.roleId,
            assignedAt: ur.assignedAt,
            assignedBy: ur.assignedBy,
          }))
      : [],
    branch_assignments: options.includeRoles
      ? snapshot.branch_assignments
          .filter((ba) => (!filterByOrg ? true : ba.restaurantId === options.orgId))
          .map((ba) => ({
            id: ba.id,
            userId: ba.userId,
            restaurantId: ba.restaurantId,
            branchId: ba.branchId,
            assignedTables: [...(ba.assignedTables || [])],
            createdAt: ba.createdAt,
          }))
      : [],
  };
}

function getRecordOrgId(moduleKey: BackupModuleKey, doc: Record<string, unknown>, docId?: string): string {
  if (moduleKey === 'restaurants') {
    if (typeof doc.restaurantId === 'string' && doc.restaurantId) return doc.restaurantId;
    if (typeof docId === 'string' && docId) return docId;
  }
  if (typeof doc.restaurantId === 'string' && doc.restaurantId) return doc.restaurantId;
  if (typeof doc.orgId === 'string' && doc.orgId) return doc.orgId;
  return '';
}

function filterDocsByOrgAndBranches(
  moduleKey: BackupModuleKey,
  entries: { id: string; data: Record<string, unknown> }[],
  orgId: string,
  branchIdSet: Set<string>,
  tableToBranch: Map<string, string>,
): Record<string, unknown>[] {
  const filterOrg = Boolean(orgId && orgId !== 'all');
  const orgFiltered = filterOrg
    ? entries.filter((entry) => {
        const recOrg = getRecordOrgId(moduleKey, entry.data, entry.id);
        if (recOrg) return recOrg === orgId;
        // For tables/orders/serviceRequests lacking explicit restaurantId, keep only if branch belongs to org
        if (moduleKey === 'advanced' && entry.id === 'default') return false;
        return false;
      })
    : entries;

  const docs = orgFiltered.map((e) => e.data);
  if (branchIdSet.size === 0) return docs;

  if (moduleKey === 'branches') {
    return docs.filter((d) => typeof d.id === 'string' && branchIdSet.has(d.id));
  }
  if (moduleKey === 'tables' || moduleKey === 'orders') {
    return docs.filter((d) => {
      const br = typeof d.branchId === 'string' ? d.branchId : '';
      return br ? branchIdSet.has(br) : false;
    });
  }
  if (moduleKey === 'serviceRequests') {
    return docs.filter((d) => {
      const tableId = typeof d.tableId === 'string' ? d.tableId : '';
      const mappedBranch = tableToBranch.get(tableId);
      return mappedBranch ? branchIdSet.has(mappedBranch) : false;
    });
  }
  return docs;
}

export function buildFilteredBackupPayload(options: {
  orgId?: string;
  branchIds?: string[];
  modules?: string[];
  includeRoles?: boolean;
  includePermissions?: boolean;
  rbacSnapshot?: RbacSnapshot | null;
}): BackupPayload {
  const orgId = options.orgId?.trim() || 'all';
  const modules = normalizeModulesList(options.modules);
  const branchIds = Array.isArray(options.branchIds)
    ? Array.from(new Set(options.branchIds.map((b) => b.trim()).filter(Boolean)))
    : [];
  const branchIdSet = new Set(branchIds);
  const includeRoles = options.includeRoles !== false;
  const includePermissions = options.includePermissions !== false;

  const allTableEntries = listLocalDocEntries<Record<string, unknown>>('tables');
  const tableToBranch = new Map<string, string>();
  for (const entry of allTableEntries) {
    if (typeof entry.data.id === 'string' && typeof entry.data.branchId === 'string') {
      tableToBranch.set(entry.data.id, entry.data.branchId);
    }
  }

  const collections: Partial<Record<BackupModuleKey, Record<string, unknown>[]>> = {};
  for (const mod of modules) {
    const entries =
      mod === 'tables' ? allTableEntries : listLocalDocEntries<Record<string, unknown>>(mod);
    const filtered = filterDocsByOrgAndBranches(mod, entries, orgId, branchIdSet, tableToBranch);
    // Recursively strip any password hashes, tokens, or secrets
    collections[mod] = filtered.map((d) => sanitizeAndInspectValue(d).clean as Record<string, unknown>);
  }

  const payload: BackupPayload = {
    format: BACKUP_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    scope: {
      orgId,
      branchIds,
      modules,
      includeRoles,
      includePermissions,
    },
    collections,
  };

  if ((includeRoles || includePermissions) && options.rbacSnapshot) {
    payload.rbac = sanitizeRbacSection(options.rbacSnapshot, {
      orgId,
      includeRoles,
      includePermissions,
    });
  }

  const totalRecords = countBackupRecords(payload);
  const checksumSha256 = sha256Hex(JSON.stringify({ collections: payload.collections, rbac: payload.rbac ?? null }));
  payload.integrity = { checksumSha256, totalRecords };

  return payload;
}

export function countBackupRecords(payload: BackupPayload): number {
  let total = 0;
  for (const mod of Object.keys(payload.collections) as BackupModuleKey[]) {
    total += payload.collections[mod]?.length ?? 0;
  }
  if (payload.rbac) {
    total += payload.rbac.roles.length;
  }
  return total;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function recordsToCsv(records: Record<string, unknown>[]): string {
  if (records.length === 0) return '';
  const headerSet = new Set<string>();
  for (const rec of records) {
    for (const key of Object.keys(rec)) {
      headerSet.add(key);
    }
  }
  const headers = Array.from(headerSet);
  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const rec of records) {
    lines.push(headers.map((h) => escapeCsvCell(rec[h])).join(','));
  }
  return lines.join('\r\n');
}

export function buildZipArchive(payload: BackupPayload): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const moduleCounts: Record<string, number> = {};

  for (const mod of Object.keys(payload.collections) as BackupModuleKey[]) {
    const docs = payload.collections[mod] || [];
    moduleCounts[mod] = docs.length;
    if (docs.length > 0) {
      files[`csv/${mod}.csv`] = strToU8(recordsToCsv(docs));
    }
  }

  if (payload.rbac) {
    if (payload.rbac.roles.length > 0) {
      files['csv/roles.csv'] = strToU8(
        recordsToCsv(payload.rbac.roles as unknown as Record<string, unknown>[]),
      );
    }
    if (payload.rbac.role_permissions.length > 0) {
      files['csv/role_permissions.csv'] = strToU8(
        recordsToCsv(payload.rbac.role_permissions as unknown as Record<string, unknown>[]),
      );
    }
  }

  const manifest = {
    format: payload.format,
    exportedAt: payload.exportedAt,
    scope: payload.scope,
    moduleCounts,
    includesRoles: Boolean(payload.rbac && payload.rbac.roles.length > 0),
    includesPermissions: Boolean(payload.rbac && payload.rbac.role_permissions.length > 0),
    roleCount: payload.rbac?.roles.length ?? 0,
    permissionCount: payload.rbac?.role_permissions.length ?? 0,
    totalRecords: countBackupRecords(payload),
    integrity: payload.integrity ?? null,
    note: 'Password hashes, login tokens, refresh tokens, and session secrets are excluded from portable backups.',
  };

  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  files['backup.json'] = strToU8(JSON.stringify(payload, null, 2));

  return zipSync(files, { level: 6 });
}

export function buildCsvBundleZip(payload: BackupPayload): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const mod of Object.keys(payload.collections) as BackupModuleKey[]) {
    const docs = payload.collections[mod] || [];
    files[`${mod}.csv`] = strToU8(recordsToCsv(docs));
  }
  if (payload.rbac) {
    if (payload.rbac.roles.length > 0) {
      files['roles.csv'] = strToU8(
        recordsToCsv(payload.rbac.roles as unknown as Record<string, unknown>[]),
      );
    }
    if (payload.rbac.role_permissions.length > 0) {
      files['role_permissions.csv'] = strToU8(
        recordsToCsv(payload.rbac.role_permissions as unknown as Record<string, unknown>[]),
      );
    }
  }
  return zipSync(files, { level: 6 });
}

export function createTempSqliteSnapshot(): { filePath: string; cleanup: () => void } | null {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dineflow-sqlite-'));
  const filePath = path.join(tempDir, 'dineflow-backup.sqlite');
  const ok = exportConsistentSqliteSnapshot(filePath);
  if (!ok || !fs.existsSync(filePath)) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    return null;
  }
  return {
    filePath,
    cleanup: () => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

function tierFromTrigger(trigger: BackupTriggerType): BackupRetentionTier {
  if (trigger === 'pre_restore_safety') return 'safety';
  return trigger;
}

export function pruneSnapshotsByPolicy(): number {
  const policy = getRetentionPolicy();
  const all = listSnapshotMeta(500);
  const byTier: Record<BackupRetentionTier, BackupSnapshotMeta[]> = {
    daily: [],
    weekly: [],
    monthly: [],
    manual: [],
    safety: [],
  };
  for (const snap of all) {
    byTier[snap.retentionTier].push(snap);
  }
  const toDelete = [
    ...byTier.daily.slice(policy.daily),
    ...byTier.weekly.slice(policy.weekly),
    ...byTier.monthly.slice(policy.monthly),
    ...byTier.manual.slice(policy.manual),
    ...byTier.safety.slice(policy.safety),
  ];
  let deleted = 0;
  for (const snap of toDelete) {
    const p = safeVaultFilePath(snap.fileName, snap.storageLocation);
    if (p && fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {}
    }
    if (deleteSnapshotMeta(snap.id)) {
      deleted++;
    }
  }
  return deleted;
}

export function createStoredSnapshot(options: {
  label?: string;
  triggerType: BackupTriggerType;
  orgId?: string;
  branchIds?: string[];
  modules?: string[];
  includeRoles?: boolean;
  includePermissions?: boolean;
  rbacSnapshot?: RbacSnapshot | null;
}): BackupSnapshotMeta {
  const now = Date.now();
  const dateObj = new Date(now);
  const dateSlug = dateObj.toISOString().slice(0, 10);
  const monthSlug = dateSlug.slice(0, 7);
  const weekNum = Math.ceil(
    (dateObj.getUTCDate() + new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), 1)).getUTCDay()) / 7,
  );
  const orgId = options.orgId?.trim() || 'all';
  const safeOrgTag = orgId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'all';
  const rand = crypto.randomBytes(2).toString('hex');

  let id = `snap-manual-${now}-${rand}`;
  if (options.triggerType === 'daily') id = `snap-daily-${dateSlug}-${safeOrgTag}`;
  else if (options.triggerType === 'weekly') id = `snap-weekly-${monthSlug}-w${weekNum}-${safeOrgTag}`;
  else if (options.triggerType === 'monthly') id = `snap-monthly-${monthSlug}-${safeOrgTag}`;
  else if (options.triggerType === 'pre_restore_safety') id = `snap-safety-${now}-${rand}`;

  const fileName = `${id}.enc`;
  const filePath = safeVaultFilePath(fileName, 'vault');
  if (!filePath) {
    throw new Error('Could not resolve safe encrypted vault path.');
  }

  const payload = buildFilteredBackupPayload({
    orgId,
    branchIds: options.branchIds,
    modules: options.modules,
    includeRoles: options.includeRoles,
    includePermissions: options.includePermissions,
    rbacSnapshot: options.rbacSnapshot,
  });

  const plaintext = JSON.stringify(payload);
  const encrypted = encryptPayloadString(plaintext);
  fs.writeFileSync(filePath, encrypted.envelope, { encoding: 'utf8', mode: 0o600 });
  const stat = fs.statSync(filePath);

  const defaultLabel =
    options.triggerType === 'daily'
      ? `Daily Automated Backup (${dateSlug})`
      : options.triggerType === 'weekly'
        ? `Weekly Retention Snapshot (${monthSlug} W${weekNum})`
        : options.triggerType === 'monthly'
          ? `Monthly Archive Snapshot (${monthSlug})`
          : options.triggerType === 'pre_restore_safety'
            ? `Pre-Restore Safety Backup (${dateSlug})`
            : `Manual Backup (${dateSlug})`;

  const meta: BackupSnapshotMeta = {
    id,
    label: options.label?.trim().slice(0, 120) || defaultLabel,
    triggerType: options.triggerType,
    retentionTier: tierFromTrigger(options.triggerType),
    orgId,
    createdAtMs: now,
    branchIds: payload.scope.branchIds,
    modules: payload.scope.modules,
    includeRoles: payload.scope.includeRoles,
    includePermissions: payload.scope.includePermissions,
    recordCount: countBackupRecords(payload),
    fileSizeBytes: stat.size,
    fileName,
    formatVersion: BACKUP_FORMAT_VERSION,
    encrypted: true,
    checksumSha256: encrypted.plaintextSha256,
    ciphertextSha256: encrypted.ciphertextSha256,
    verifiedAtMs: now,
    verificationStatus: 'verified',
    storageLocation: 'vault',
  };

  saveSnapshotMeta(meta);
  pruneSnapshotsByPolicy();
  return meta;
}

export function readStoredSnapshotPayload(id: string): {
  meta: BackupSnapshotMeta;
  payload: BackupPayload;
} | null {
  if (!SAFE_ID_RE.test(id)) return null;
  const meta = getSnapshotMeta(id);
  if (!meta) return null;
  const loc = meta.storageLocation || (meta.encrypted ? 'vault' : 'legacy');
  let filePath = safeVaultFilePath(meta.fileName, loc);
  if (!filePath || !fs.existsSync(filePath)) {
    // Legacy fallback check inside old data/backups directory
    filePath = safeVaultFilePath(meta.fileName, 'legacy');
    if (!filePath || !fs.existsSync(filePath)) return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (meta.encrypted) {
      const dec = decryptPayloadEnvelope(raw);
      if (!dec.ok || !dec.plaintext) {
        updateSnapshotVerification(meta.id, 'corrupted', Date.now());
        createBackupAlert({
          id: `alt-corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
          severity: 'error',
          category: 'integrity',
          orgId: meta.orgId,
          message: `Encrypted snapshot "${meta.label}" failed integrity check.`,
          details: { snapshotId: meta.id, error: dec.error },
          createdAtMs: Date.now(),
        });
        return null;
      }
      if (meta.checksumSha256 && dec.plaintextSha256 !== meta.checksumSha256) {
        updateSnapshotVerification(meta.id, 'corrupted', Date.now());
        return null;
      }
      return { meta, payload: JSON.parse(dec.plaintext) as BackupPayload };
    }
    return { meta, payload: JSON.parse(raw) as BackupPayload };
  } catch {
    updateSnapshotVerification(meta.id, 'corrupted', Date.now());
    return null;
  }
}

export function verifySnapshotIntegrity(id: string): {
  ok: boolean;
  status: 'verified' | 'corrupted' | 'missing';
  error?: string;
  recordCount?: number;
  checkedAtMs: number;
} {
  const checkedAtMs = Date.now();
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, status: 'missing', error: 'Invalid snapshot ID.', checkedAtMs };
  }
  const meta = getSnapshotMeta(id);
  if (!meta) {
    return { ok: false, status: 'missing', error: 'Snapshot not found.', checkedAtMs };
  }
  const loc = meta.storageLocation || (meta.encrypted ? 'vault' : 'legacy');
  let filePath = safeVaultFilePath(meta.fileName, loc);
  if (!filePath || !fs.existsSync(filePath)) {
    filePath = safeVaultFilePath(meta.fileName, 'legacy');
    if (!filePath || !fs.existsSync(filePath)) {
      updateSnapshotVerification(meta.id, 'corrupted', checkedAtMs);
      return { ok: false, status: 'missing', error: 'Backup file missing from vault.', checkedAtMs };
    }
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    let plaintext = raw;
    if (meta.encrypted) {
      const dec = decryptPayloadEnvelope(raw);
      if (!dec.ok || !dec.plaintext) {
        updateSnapshotVerification(meta.id, 'corrupted', checkedAtMs);
        createBackupAlert({
          id: `alt-int-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
          severity: 'error',
          category: 'integrity',
          orgId: meta.orgId,
          message: `Integrity check failed for "${meta.label}": ${dec.error || 'corrupted archive'}.`,
          details: { snapshotId: meta.id },
          createdAtMs: checkedAtMs,
        });
        return { ok: false, status: 'corrupted', error: dec.error, checkedAtMs };
      }
      if (meta.checksumSha256 && dec.plaintextSha256 !== meta.checksumSha256) {
        updateSnapshotVerification(meta.id, 'corrupted', checkedAtMs);
        return { ok: false, status: 'corrupted', error: 'SHA-256 mismatch.', checkedAtMs };
      }
      plaintext = dec.plaintext;
    }
    const parsed = JSON.parse(plaintext) as BackupPayload;
    if (!parsed || typeof parsed !== 'object' || !parsed.collections) {
      updateSnapshotVerification(meta.id, 'corrupted', checkedAtMs);
      return { ok: false, status: 'corrupted', error: 'Malformed backup structure.', checkedAtMs };
    }
    updateSnapshotVerification(meta.id, 'verified', checkedAtMs);
    return {
      ok: true,
      status: 'verified',
      recordCount: countBackupRecords(parsed),
      checkedAtMs,
    };
  } catch (err) {
    updateSnapshotVerification(meta.id, 'corrupted', checkedAtMs);
    return {
      ok: false,
      status: 'corrupted',
      error: err instanceof Error ? err.message : 'Verification error.',
      checkedAtMs,
    };
  }
}

export function verifyAllSnapshots(orgFilter?: string): {
  total: number;
  verified: number;
  corrupted: number;
  results: { id: string; status: string; error?: string }[];
} {
  const snaps = listSnapshotMeta(500).filter((s) =>
    orgFilter && orgFilter !== 'all' ? s.orgId === orgFilter : true,
  );
  let verified = 0;
  let corrupted = 0;
  const results: { id: string; status: string; error?: string }[] = [];
  for (const snap of snaps) {
    const res = verifySnapshotIntegrity(snap.id);
    if (res.ok) verified++;
    else corrupted++;
    results.push({ id: snap.id, status: res.status, error: res.error });
  }
  return { total: snaps.length, verified, corrupted, results };
}

export function deleteStoredSnapshot(id: string): boolean {
  if (!SAFE_ID_RE.test(id)) return false;
  const meta = getSnapshotMeta(id);
  if (!meta) return false;
  const loc = meta.storageLocation || (meta.encrypted ? 'vault' : 'legacy');
  const filePath = safeVaultFilePath(meta.fileName, loc);
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {}
  }
  const legacyPath = safeVaultFilePath(meta.fileName, 'legacy');
  if (legacyPath && fs.existsSync(legacyPath)) {
    try {
      fs.unlinkSync(legacyPath);
    } catch {}
  }
  return deleteSnapshotMeta(id);
}

export function hasScheduledSnapshot(triggerType: 'daily' | 'weekly' | 'monthly', orgId = 'all'): boolean {
  const dateObj = new Date();
  const dateSlug = dateObj.toISOString().slice(0, 10);
  const monthSlug = dateSlug.slice(0, 7);
  const weekNum = Math.ceil(
    (dateObj.getUTCDate() + new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), 1)).getUTCDay()) / 7,
  );
  const safeOrgTag = orgId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'all';
  const id =
    triggerType === 'daily'
      ? `snap-daily-${dateSlug}-${safeOrgTag}`
      : triggerType === 'weekly'
        ? `snap-weekly-${monthSlug}-w${weekNum}-${safeOrgTag}`
        : `snap-monthly-${monthSlug}-${safeOrgTag}`;
  const meta = getSnapshotMeta(id);
  // Only count an encrypted, non-corrupted snapshot as fulfilling the scheduled backup
  return Boolean(meta && meta.encrypted && meta.verificationStatus !== 'corrupted');
}

export function getNextScheduledBackupMs(): number {
  const policy = getRetentionPolicy();
  const now = new Date();
  const candidate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), policy.scheduledHourUtc, 0, 0),
  );
  if (candidate.getTime() <= now.getTime()) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate.getTime();
}

export function createSignedDownloadToken(
  claims: Omit<SignedDownloadClaims, 'v' | 'exp'>,
): { token: string; expiresAtMs: number } {
  const exp = Date.now() + DOWNLOAD_TOKEN_TTL_MS;
  const full: SignedDownloadClaims = { v: 1, ...claims, exp };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(body)
    .digest('base64url');
  return { token: `${body}.${sig}`, expiresAtMs: exp };
}

export function verifySignedDownloadToken(token: string | undefined): SignedDownloadClaims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(body)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedDownloadClaims;
    if (claims.v !== 1 || !claims.exp || Date.now() > claims.exp) return null;
    return claims;
  } catch {
    return null;
  }
}

export function analyzeRestorePreview(
  raw: unknown,
  options?: {
    targetOrgId?: string;
    selectedBranchIds?: string[];
    mode?: 'merge' | 'replace';
  },
): RestorePreviewSummary {
  const warnings: string[] = [];
  const relationshipIssues: RelationshipIssue[] = [];
  const targetOrgId = options?.targetOrgId?.trim() || 'all';
  const mode = options?.mode === 'replace' ? 'replace' : 'merge';
  const selectedBranchIds = Array.isArray(options?.selectedBranchIds)
    ? options!.selectedBranchIds.filter(Boolean)
    : [];
  const selectedBranchSet = new Set(selectedBranchIds);

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      format: 'unknown',
      exportedAt: null,
      sourceOrgId: 'unknown',
      targetOrgId,
      totalRecords: 0,
      modules: [],
      detectedOrgIds: [],
      detectedBranchIds: [],
      includesRoles: false,
      includesPermissions: false,
      roleCount: 0,
      permissionCount: 0,
      duplicateCount: 0,
      securityBlocked: false,
      strippedSecretFields: 0,
      relationshipIssues: [],
      warnings: ['Backup file must be a valid JSON object.'],
    };
  }

  const serializedBytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  if (serializedBytes > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      format: 'oversized',
      exportedAt: null,
      sourceOrgId: 'unknown',
      targetOrgId,
      totalRecords: 0,
      modules: [],
      detectedOrgIds: [],
      detectedBranchIds: [],
      includesRoles: false,
      includesPermissions: false,
      roleCount: 0,
      permissionCount: 0,
      duplicateCount: 0,
      securityBlocked: true,
      strippedSecretFields: 0,
      relationshipIssues: [],
      warnings: ['Backup exceeds the 10 MB safety limit.'],
    };
  }

  const inspection = sanitizeAndInspectValue(raw);
  if (inspection.tooDeep) {
    return {
      valid: false,
      format: 'malformed',
      exportedAt: null,
      sourceOrgId: 'unknown',
      targetOrgId,
      totalRecords: 0,
      modules: [],
      detectedOrgIds: [],
      detectedBranchIds: [],
      includesRoles: false,
      includesPermissions: false,
      roleCount: 0,
      permissionCount: 0,
      duplicateCount: 0,
      securityBlocked: true,
      strippedSecretFields: inspection.strippedSecrets,
      relationshipIssues: [],
      warnings: ['Backup nesting depth exceeded safety limit.'],
    };
  }

  if (inspection.blockedProto) {
    warnings.push('Unsafe prototype-pollution keys were detected and blocked.');
  }
  if (inspection.strippedSecrets > 0) {
    warnings.push(
      `Stripped ${inspection.strippedSecrets} sensitive credential/token field(s) automatically.`,
    );
  }

  const obj = inspection.clean as Record<string, unknown>;
  const format = typeof obj.format === 'string' ? obj.format : 'unknown';
  const formatOk = format === BACKUP_FORMAT_VERSION || format === LEGACY_FORMAT_VERSION;
  if (!formatOk) {
    warnings.push(`Unexpected format identifier "${format}". Only DineFlow/Fyntric v1/v2 backups can be restored.`);
  }

  const scopeObj = (obj.scope && typeof obj.scope === 'object' ? obj.scope : {}) as Record<string, unknown>;
  const sourceOrgId = typeof scopeObj.orgId === 'string' && scopeObj.orgId ? scopeObj.orgId : 'all';

  const colsRaw = obj.collections;
  if (!colsRaw || typeof colsRaw !== 'object' || Array.isArray(colsRaw)) {
    return {
      valid: false,
      format,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
      sourceOrgId,
      targetOrgId,
      totalRecords: 0,
      modules: [],
      detectedOrgIds: [],
      detectedBranchIds: [],
      includesRoles: false,
      includesPermissions: false,
      roleCount: 0,
      permissionCount: 0,
      duplicateCount: 0,
      securityBlocked: inspection.blockedProto,
      strippedSecretFields: inspection.strippedSecrets,
      relationshipIssues: [],
      warnings: ['Backup is missing a valid "collections" object.'],
    };
  }

  const cols = colsRaw as Record<string, unknown>;
  const orgSet = new Set<string>();
  const branchSet = new Set<string>();
  const backupBranchIds = new Set<string>();
  const backupCategoryIds = new Set<string>();
  const backupTableIds = new Set<string>();
  const modules: ModuleRestorePlan[] = [];
  let totalRecords = 0;
  let duplicateCount = 0;

  // First pass: collect entity IDs for relationship checks
  const rawBranches = Array.isArray(cols.branches) ? (cols.branches as Record<string, unknown>[]) : [];
  for (const b of rawBranches) {
    if (b && typeof b.id === 'string') backupBranchIds.add(b.id);
  }
  const rawCats = Array.isArray(cols.categories) ? (cols.categories as Record<string, unknown>[]) : [];
  for (const c of rawCats) {
    if (c && typeof c.id === 'string') backupCategoryIds.add(c.id);
  }
  const rawTables = Array.isArray(cols.tables) ? (cols.tables as Record<string, unknown>[]) : [];
  for (const t of rawTables) {
    if (t && typeof t.id === 'string') backupTableIds.add(t.id);
  }

  // Include existing org-scoped branch/category/table IDs so partial restores validate accurately
  const filterExistingByOrg = (entries: { id: string; data: Record<string, unknown> }[]) =>
    targetOrgId !== 'all'
      ? entries.filter((e) => getRecordOrgId('branches', e.data, e.id) === targetOrgId)
      : entries;
  const existingBranchEntries = filterExistingByOrg(listLocalDocEntries<Record<string, unknown>>('branches'));
  const existingCatEntries = filterExistingByOrg(listLocalDocEntries<Record<string, unknown>>('categories'));
  const existingTableEntries = filterExistingByOrg(listLocalDocEntries<Record<string, unknown>>('tables'));
  const allKnownBranchIds = new Set([...backupBranchIds, ...existingBranchEntries.map((e) => e.id)]);
  const allKnownCategoryIds = new Set([...backupCategoryIds, ...existingCatEntries.map((e) => e.id)]);
  const allKnownTableIds = new Set([...backupTableIds, ...existingTableEntries.map((e) => e.id)]);

  for (const mod of ALL_BACKUP_MODULES) {
    const arr = cols[mod];
    if (!Array.isArray(arr)) continue;
    const existingEntries = listLocalDocEntries<Record<string, unknown>>(mod);
    const existingIdSet = new Set(existingEntries.map((e) => e.id));
    const seenBackupIds = new Set<string>();
    let willInsert = 0;
    let willUpdate = 0;
    let duplicateIdsInBackup = 0;
    let validCount = 0;

    for (let idx = 0; idx < arr.length; idx++) {
      const rec = arr[idx];
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      const d = rec as Record<string, unknown>;
      validCount++;
      const docId = resolveDocIdForBackup(mod, d, idx, targetOrgId);

      if (seenBackupIds.has(docId)) {
        duplicateIdsInBackup++;
        duplicateCount++;
      } else {
        seenBackupIds.add(docId);
      }

      const recOrg = getRecordOrgId(mod, d, docId);
      if (recOrg) orgSet.add(recOrg);
      if (mod === 'branches' && typeof d.id === 'string') branchSet.add(d.id);
      if ((mod === 'orders' || mod === 'tables') && typeof d.branchId === 'string') {
        branchSet.add(d.branchId);
      }

      // Skip branch-unrelated items when calculating branch-filtered preview counts
      if (
        selectedBranchSet.size > 0 &&
        (mod === 'branches' || mod === 'tables' || mod === 'orders')
      ) {
        const bKey = mod === 'branches' ? String(d.id || '') : String(d.branchId || '');
        if (bKey && !selectedBranchSet.has(bKey)) continue;
      }

      if (existingIdSet.has(docId)) willUpdate++;
      else willInsert++;

      // Relationship integrity checks
      if (mod === 'products' && typeof d.categoryId === 'string' && d.categoryId && !allKnownCategoryIds.has(d.categoryId)) {
        relationshipIssues.push({
          severity: 'warning',
          module: mod,
          recordId: docId,
          field: 'categoryId',
          message: `Product references missing category "${d.categoryId}".`,
        });
      }
      if ((mod === 'tables' || mod === 'orders') && typeof d.branchId === 'string' && d.branchId && !allKnownBranchIds.has(d.branchId)) {
        relationshipIssues.push({
          severity: 'warning',
          module: mod,
          recordId: docId,
          field: 'branchId',
          message: `${mod === 'tables' ? 'Table' : 'Order'} references missing branch "${d.branchId}".`,
        });
      }
      if (mod === 'serviceRequests' && typeof d.tableId === 'string' && d.tableId && !allKnownTableIds.has(d.tableId)) {
        relationshipIssues.push({
          severity: 'warning',
          module: mod,
          recordId: docId,
          field: 'tableId',
          message: `Service request references missing table "${d.tableId}".`,
        });
      }
    }

    const willDelete =
      mode === 'replace'
        ? existingEntries.filter((e) => {
            if (targetOrgId !== 'all') {
              const rOrg = getRecordOrgId(mod, e.data, e.id);
              if (rOrg !== targetOrgId) return false;
            }
            if (selectedBranchSet.size > 0) {
              if (mod === 'branches') return selectedBranchSet.has(e.id);
              if (mod === 'tables' || mod === 'orders') {
                return selectedBranchSet.has(String(e.data.branchId || ''));
              }
              return false;
            }
            return true;
          }).length
        : 0;

    modules.push({
      module: mod,
      count: validCount,
      willInsert,
      willUpdate,
      willDelete,
      duplicateIdsInBackup,
    });
    totalRecords += validCount;
  }

  // Enforce multi-tenant org ownership warning / block
  let crossOrgBlocked = false;
  if (targetOrgId !== 'all') {
    const foreignOrgs = Array.from(orgSet).filter((id) => id !== targetOrgId);
    if (foreignOrgs.length > 0) {
      crossOrgBlocked = true;
      warnings.push(
        `Organization mismatch: backup contains records for "${foreignOrgs.join(', ')}", which do not match target organization "${targetOrgId}".`,
      );
    }
  }

  if (duplicateCount > 0) {
    warnings.push(`Detected ${duplicateCount} duplicate record ID(s) inside backup file.`);
  }

  const unknownKeys = Object.keys(cols).filter(
    (k) => !(ALL_BACKUP_MODULES as readonly string[]).includes(k),
  );
  if (unknownKeys.length > 0) {
    warnings.push(`Skipped unrecognized collection(s): ${unknownKeys.join(', ')}.`);
  }

  const rbac = obj.rbac && typeof obj.rbac === 'object' ? (obj.rbac as Partial<BackupRbacSection>) : undefined;
  const roleCount = Array.isArray(rbac?.roles) ? rbac!.roles.length : 0;
  const permissionCount = Array.isArray(rbac?.role_permissions) ? rbac!.role_permissions.length : 0;
  const includesRoles = roleCount > 0;
  const includesPermissions = permissionCount > 0;

  if (includesRoles || includesPermissions) {
    warnings.push('Role templates & permissions are included. Staff passwords and login sessions are never overwritten.');
  }

  // Verify embedded payload checksum if present — mismatch blocks restore
  let checksumMismatch = false;
  const integrityObj =
    obj.integrity && typeof obj.integrity === 'object'
      ? (obj.integrity as { checksumSha256?: string })
      : undefined;
  if (integrityObj?.checksumSha256) {
    const computed = sha256Hex(JSON.stringify({ collections: obj.collections, rbac: obj.rbac ?? null }));
    if (computed !== integrityObj.checksumSha256) {
      checksumMismatch = true;
      warnings.push('Embedded backup checksum does not match payload contents (tampered or corrupted file).');
    }
  }

  const securityBlocked = inspection.blockedProto || crossOrgBlocked || checksumMismatch;

  return {
    valid: formatOk && !securityBlocked && (totalRecords > 0 || includesRoles || includesPermissions),
    format,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
    sourceOrgId,
    targetOrgId,
    totalRecords,
    modules,
    detectedOrgIds: Array.from(orgSet),
    detectedBranchIds: Array.from(branchSet),
    includesRoles,
    includesPermissions,
    roleCount,
    permissionCount,
    duplicateCount,
    securityBlocked,
    strippedSecretFields: inspection.strippedSecrets,
    relationshipIssues: relationshipIssues.slice(0, 40),
    warnings,
  };
}

export function executeTransactionalRestore(options: {
  payload: unknown;
  sourceLabel: string;
  sourceSnapshotId?: string | null;
  targetOrgId: string;
  branchIds?: string[];
  modules?: string[];
  mode: 'merge' | 'replace';
  restoreRoles?: boolean;
  restorePermissions?: boolean;
  actorUserId: string;
  actorEmail: string;
  rbacSnapshotForSafety?: RbacSnapshot | null;
  beforeCommitHook?: () => void;
  onApplyRbac?: (rbac: BackupRbacSection, flags: { restoreRoles: boolean; restorePermissions: boolean }) => number;
}): {
  ok: boolean;
  verified: boolean;
  status: 'verified' | 'rolled_back' | 'failed';
  safetySnapshotId: string | null;
  restoreHistoryId: string;
  mode: 'merge' | 'replace';
  inserted: number;
  updated: number;
  deleted: number;
  restoredCounts: Record<string, number>;
  rolesRestored: number;
  preview: RestorePreviewSummary;
  error?: string;
} {
  const targetOrgId = options.targetOrgId?.trim() || 'all';
  const branchIds = Array.isArray(options.branchIds)
    ? Array.from(new Set(options.branchIds.map((b) => b.trim()).filter(Boolean)))
    : [];
  const branchSet = new Set(branchIds);
  const selectedModules = normalizeModulesList(options.modules);
  const restoreHistoryId = `rst-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

  const preview = analyzeRestorePreview(options.payload, {
    targetOrgId,
    selectedBranchIds: branchIds,
    mode: options.mode,
  });

  if (!preview.valid) {
    saveRestoreHistory({
      id: restoreHistoryId,
      sourceLabel: options.sourceLabel,
      sourceSnapshotId: options.sourceSnapshotId ?? null,
      safetySnapshotId: null,
      orgId: targetOrgId,
      branchIds,
      modules: selectedModules,
      mode: options.mode,
      actorUserId: options.actorUserId,
      actorEmail: options.actorEmail,
      status: 'failed',
      verified: false,
      insertedCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      rolesRestored: 0,
      restoredCounts: {},
      errorMessage: preview.warnings[0] || 'Backup failed validation.',
      createdAtMs: Date.now(),
    });
    return {
      ok: false,
      verified: false,
      status: 'failed',
      safetySnapshotId: null,
      restoreHistoryId,
      mode: options.mode,
      inserted: 0,
      updated: 0,
      deleted: 0,
      restoredCounts: {},
      rolesRestored: 0,
      preview,
      error: preview.warnings[0] || 'Backup failed validation.',
    };
  }

  // 1. Capture automatic encrypted safety backup before mutating any production record
  let safetySnapshotId: string | null = null;
  try {
    const safety = createStoredSnapshot({
      label: `Safety backup before restoring "${options.sourceLabel.slice(0, 60)}"`,
      triggerType: 'pre_restore_safety',
      orgId: targetOrgId,
      branchIds,
      modules: selectedModules,
      includeRoles: Boolean(options.restoreRoles),
      includePermissions: Boolean(options.restorePermissions),
      rbacSnapshot: options.rbacSnapshotForSafety ?? null,
    });
    safetySnapshotId = safety.id;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create pre-restore safety snapshot.';
    createBackupAlert({
      id: `alt-safety-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      severity: 'error',
      category: 'restore_failure',
      orgId: targetOrgId,
      message: `Restore aborted because pre-restore safety backup failed: ${msg}`,
      details: { sourceLabel: options.sourceLabel },
      createdAtMs: Date.now(),
    });
    return {
      ok: false,
      verified: false,
      status: 'failed',
      safetySnapshotId: null,
      restoreHistoryId,
      mode: options.mode,
      inserted: 0,
      updated: 0,
      deleted: 0,
      restoredCounts: {},
      rolesRestored: 0,
      preview,
      error: `Restore aborted: ${msg}`,
    };
  }

  // 2. Build sanitized, org- & branch-scoped atomic restore operations
  const cleanPayload = sanitizeAndInspectValue(options.payload).clean as BackupPayload;
  const operations: AtomicRestoreOperation[] = [];
  const expectedIdsByCollection = new Map<string, string[]>();

  for (const mod of selectedModules) {
    const rawDocs = cleanPayload.collections?.[mod];
    if (!Array.isArray(rawDocs)) continue;

    // Filter to branch scope when branch-level restore is requested
    const scopedDocs = rawDocs.filter((d) => {
      if (!d || typeof d !== 'object') return false;
      if (branchSet.size === 0) return true;
      if (mod === 'branches') return branchSet.has(String(d.id || ''));
      if (mod === 'tables' || mod === 'orders') return branchSet.has(String(d.branchId || ''));
      return false;
    });

    if (branchSet.size > 0 && mod !== 'branches' && mod !== 'tables' && mod !== 'orders') {
      continue;
    }

    const items = scopedDocs.map((d, idx) => {
      const id = resolveDocIdForBackup(mod, d, idx, targetOrgId);
      // Stamp target organizationId when scoped to an org
      const data =
        targetOrgId !== 'all' && !d.restaurantId
          ? { ...d, restaurantId: targetOrgId }
          : d;
      return { id, data };
    });

    let deleteIds: string[] | undefined = undefined;
    if (options.mode === 'replace') {
      if (targetOrgId !== 'all' || branchSet.size > 0) {
        const existing = listLocalDocEntries<Record<string, unknown>>(mod);
        deleteIds = existing
          .filter((e) => {
            if (targetOrgId !== 'all') {
              const recOrg = getRecordOrgId(mod, e.data, e.id);
              if (recOrg !== targetOrgId) return false;
            }
            if (branchSet.size > 0) {
              if (mod === 'branches') return branchSet.has(e.id);
              if (mod === 'tables' || mod === 'orders') {
                return branchSet.has(String(e.data.branchId || ''));
              }
              return false;
            }
            return true;
          })
          .map((e) => e.id);
      }
    }

    operations.push({
      collection: mod,
      mode: options.mode,
      items,
      deleteIds,
    });
    expectedIdsByCollection.set(mod, items.map((i) => i.id));
  }

  // 3. Execute single atomic SQLite transaction
  const txResult = runAtomicRestoreTransaction(operations, {
    beforeCommitHook: options.beforeCommitHook,
  });

  if (!txResult.ok) {
    createBackupAlert({
      id: `alt-rst-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      severity: 'error',
      category: 'restore_failure',
      orgId: targetOrgId,
      message: `Restore rolled back cleanly: ${txResult.error || 'transaction error'}.`,
      details: { sourceLabel: options.sourceLabel, safetySnapshotId },
      createdAtMs: Date.now(),
    });
    saveRestoreHistory({
      id: restoreHistoryId,
      sourceLabel: options.sourceLabel,
      sourceSnapshotId: options.sourceSnapshotId ?? null,
      safetySnapshotId,
      orgId: targetOrgId,
      branchIds,
      modules: selectedModules,
      mode: options.mode,
      actorUserId: options.actorUserId,
      actorEmail: options.actorEmail,
      status: 'rolled_back',
      verified: false,
      insertedCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      rolesRestored: 0,
      restoredCounts: {},
      errorMessage: txResult.error || 'Transaction rolled back.',
      createdAtMs: Date.now(),
    });
    return {
      ok: false,
      verified: false,
      status: 'rolled_back',
      safetySnapshotId,
      restoreHistoryId,
      mode: options.mode,
      inserted: 0,
      updated: 0,
      deleted: 0,
      restoredCounts: {},
      rolesRestored: 0,
      preview,
      error: txResult.error || 'Restore failed and was rolled back.',
    };
  }

  // 4. Post-restore verification: read back every restored record ID and verify DB integrity
  let verificationError: string | null = null;
  for (const [col, expectedIds] of expectedIdsByCollection.entries()) {
    const actualIds = new Set(listLocalDocEntries(col).map((e) => e.id));
    for (const expectedId of expectedIds) {
      if (!actualIds.has(expectedId)) {
        verificationError = `Post-restore check failed: missing ${col}/${expectedId}.`;
        break;
      }
    }
    if (verificationError) break;
  }

  const dbCheck = checkSqliteIntegrity();
  if (!dbCheck.ok) {
    verificationError = `SQLite integrity check failed after restore: ${dbCheck.detail}`;
  }

  let rolesRestored = 0;
  if (
    !verificationError &&
    cleanPayload.rbac &&
    (options.restoreRoles || options.restorePermissions) &&
    options.onApplyRbac
  ) {
    rolesRestored = options.onApplyRbac(cleanPayload.rbac, {
      restoreRoles: Boolean(options.restoreRoles),
      restorePermissions: Boolean(options.restorePermissions),
    });
  }

  const verified = !verificationError;
  if (!verified) {
    createBackupAlert({
      id: `alt-ver-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      severity: 'error',
      category: 'restore_failure',
      orgId: targetOrgId,
      message: verificationError || 'Post-restore verification failed.',
      details: { safetySnapshotId, restoreHistoryId },
      createdAtMs: Date.now(),
    });
  }

  saveRestoreHistory({
    id: restoreHistoryId,
    sourceLabel: options.sourceLabel,
    sourceSnapshotId: options.sourceSnapshotId ?? null,
    safetySnapshotId,
    orgId: targetOrgId,
    branchIds,
    modules: selectedModules,
    mode: options.mode,
    actorUserId: options.actorUserId,
    actorEmail: options.actorEmail,
    status: verified ? 'verified' : 'failed',
    verified,
    insertedCount: txResult.inserted,
    updatedCount: txResult.updated,
    deletedCount: txResult.deleted,
    rolesRestored,
    restoredCounts: txResult.restoredCounts,
    errorMessage: verificationError,
    createdAtMs: Date.now(),
  });

  return {
    ok: verified,
    verified,
    status: verified ? 'verified' : 'failed',
    safetySnapshotId,
    restoreHistoryId,
    mode: options.mode,
    inserted: txResult.inserted,
    updated: txResult.updated,
    deleted: txResult.deleted,
    restoredCounts: txResult.restoredCounts,
    rolesRestored,
    preview,
    error: verificationError ?? undefined,
  };
}

export function getBackupDashboardTelemetry(orgFilter?: string) {
  const allSnapshots = listSnapshotMeta(500);
  const snapshots =
    orgFilter && orgFilter !== 'all'
      ? allSnapshots.filter((s) => s.orgId === orgFilter || s.orgId === 'all')
      : allSnapshots;
  const alerts = listBackupAlerts(50, orgFilter);
  const openAlerts = alerts.filter((a) => !a.acknowledged);
  const restores = listRestoreHistory(30, orgFilter);
  const policy = getRetentionPolicy();
  const dbCheck = checkSqliteIntegrity();

  // Only count explicitly verified encrypted snapshots as lastSuccessfulBackup
  const lastSuccessful =
    snapshots.find((s) => s.verificationStatus === 'verified' && s.encrypted) ??
    snapshots.find((s) => s.verificationStatus === 'verified') ??
    null;
  const totalVaultBytes = snapshots.reduce((sum, s) => sum + (s.fileSizeBytes || 0), 0);
  const dbPath = getLocalDbPath();
  const dbSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;

  const corruptedCount = snapshots.filter((s) => s.verificationStatus === 'corrupted').length;
  const recoveryStatus: 'healthy' | 'warning' | 'degraded' =
    !dbCheck.ok || corruptedCount > 0 || openAlerts.some((a) => a.severity === 'error')
      ? 'degraded'
      : !lastSuccessful
        ? 'warning'
        : 'healthy';

  return {
    lastSuccessfulBackup: lastSuccessful,
    nextScheduledBackupMs: getNextScheduledBackupMs(),
    storage: {
      vaultBytes: totalVaultBytes,
      productionDbBytes: dbSizeBytes,
      vaultSeparated: path.resolve(getBackupVaultDir()) !== path.resolve(getLocalDataDir()),
      snapshotCount: snapshots.length,
      encryptedCount: snapshots.filter((s) => s.encrypted).length,
    },
    countsByTier: {
      daily: snapshots.filter((s) => s.retentionTier === 'daily').length,
      weekly: snapshots.filter((s) => s.retentionTier === 'weekly').length,
      monthly: snapshots.filter((s) => s.retentionTier === 'monthly').length,
      manual: snapshots.filter((s) => s.retentionTier === 'manual').length,
      safety: snapshots.filter((s) => s.retentionTier === 'safety').length,
    },
    alerts,
    openAlertCount: openAlerts.length,
    restoreHistory: restores,
    policy,
    databaseIntegrity: dbCheck,
    recoveryStatus,
  };
}
