import type {
  AdvancedState,
  AuditLogRecord,
  Branch,
  MenuCategory,
  MenuProduct,
  OrderRecord,
  Restaurant,
  RestaurantTable,
  ServiceRequestRecord,
} from '../types.ts';

export type LocalCollectionName =
  | 'restaurants'
  | 'branches'
  | 'categories'
  | 'products'
  | 'tables'
  | 'orders'
  | 'serviceRequests'
  | 'auditLogs'
  | 'advanced';

export interface LocalPublicMenu {
  restaurants: Restaurant[];
  branches: Branch[];
  categories: MenuCategory[];
  products: MenuProduct[];
  tables: RestaurantTable[];
}

export interface LocalWorkspace extends LocalPublicMenu {
  orders: OrderRecord[];
  serviceRequests: ServiceRequestRecord[];
  auditLogs: AuditLogRecord[];
  advanced: AdvancedState | null;
}

export async function loadLocalPublicMenu(): Promise<LocalPublicMenu | null> {
  try {
    const res = await fetch('/api/local-db/public-menu');
    if (!res.ok) return null;
    return (await res.json()) as LocalPublicMenu;
  } catch {
    return null;
  }
}

export async function loadLocalWorkspace(token: string): Promise<LocalWorkspace | null> {
  if (!token) return null;
  try {
    const res = await fetch('/api/local-db/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as LocalWorkspace;
  } catch {
    return null;
  }
}

export async function saveLocalDoc(
  collection: LocalCollectionName,
  docId: string,
  data: unknown,
  token?: string,
): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetch(
      `/api/local-db/doc/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ data }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteLocalDoc(
  collection: LocalCollectionName,
  docId: string,
  token?: string,
): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetch(
      `/api/local-db/doc/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function saveLocalCollection(
  collection: LocalCollectionName,
  items: { id: string; data: unknown }[],
  token?: string,
): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetch(`/api/local-db/collection/${encodeURIComponent(collection)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ items }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function submitServiceRequestToLocalDb(
  request: ServiceRequestRecord,
): Promise<boolean> {
  try {
    const res = await fetch('/api/service-requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export type BackupModuleKey =
  | 'restaurants'
  | 'branches'
  | 'categories'
  | 'products'
  | 'tables'
  | 'orders'
  | 'serviceRequests'
  | 'notifications'
  | 'auditLogs'
  | 'advanced';

export type BackupTriggerType = 'daily' | 'weekly' | 'monthly' | 'manual' | 'pre_restore_safety';
export type BackupRetentionTier = 'daily' | 'weekly' | 'monthly' | 'manual' | 'safety';

export interface RetentionPolicy {
  daily: number;
  weekly: number;
  monthly: number;
  manual: number;
  safety: number;
  scheduledHourUtc: number;
  weeklyDayUtc: number;
  monthlyDayUtc: number;
}

export interface BackupSnapshotMeta {
  id: string;
  label: string;
  triggerType: BackupTriggerType;
  retentionTier: BackupRetentionTier;
  orgId: string;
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

export interface DrDashboardTelemetry {
  lastSuccessfulBackup: BackupSnapshotMeta | null;
  nextScheduledBackupMs: number;
  storage: {
    vaultBytes: number;
    productionDbBytes: number;
    vaultSeparated: boolean;
    snapshotCount: number;
    encryptedCount: number;
  };
  countsByTier: Record<BackupRetentionTier, number>;
  alerts: BackupAlertEntry[];
  openAlertCount: number;
  restoreHistory: RestoreHistoryEntry[];
  policy: RetentionPolicy;
  databaseIntegrity: { ok: boolean; detail: string };
  recoveryStatus: 'healthy' | 'warning' | 'degraded';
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

export interface BackupExportOptions {
  format: 'json' | 'csv' | 'zip';
  orgId?: string;
  branchIds?: string[];
  modules?: string[];
  includeRoles?: boolean;
  includePermissions?: boolean;
}

export interface BackupDownloadResult {
  ok: boolean;
  blob?: Blob;
  filename?: string;
  error?: string;
}

function parseFilenameFromHeader(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/.exec(header);
  return match?.[1] || fallback;
}

function buildExportParams(options: {
  format?: string;
  orgId?: string;
  branchIds?: string[];
  modules?: string[];
  includeRoles?: boolean;
  includePermissions?: boolean;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (options.format) params.set('format', options.format);
  if (options.orgId) params.set('orgId', options.orgId);
  if (options.branchIds && options.branchIds.length > 0) {
    params.set('branches', options.branchIds.join(','));
  }
  if (options.modules && options.modules.length > 0) {
    params.set('modules', options.modules.join(','));
  }
  params.set('includeRoles', options.includeRoles === false ? 'false' : 'true');
  params.set('includePermissions', options.includePermissions === false ? 'false' : 'true');
  return params;
}

export async function exportLocalDbBackup(token: string): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  try {
    const res = await fetch('/api/local-db/backup', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function fetchDrDashboard(
  token: string,
  orgId = 'all',
): Promise<{ ok: boolean; data?: DrDashboardTelemetry; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch(`/api/local-db/dr/dashboard?orgId=${encodeURIComponent(orgId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'Could not load DR dashboard.' };
    }
    const data = (await res.json()) as DrDashboardTelemetry;
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error loading DR dashboard.' };
  }
}

export async function updateRetentionPolicy(
  token: string,
  patch: Partial<RetentionPolicy>,
): Promise<{ ok: boolean; policy?: RetentionPolicy; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch('/api/local-db/dr/policy', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });
    const json = (await res.json().catch(() => ({}))) as { policy?: RetentionPolicy; error?: string };
    if (!res.ok || !json.policy) {
      return { ok: false, error: json.error || 'Could not save retention policy.' };
    }
    return { ok: true, policy: json.policy };
  } catch {
    return { ok: false, error: 'Network error saving retention policy.' };
  }
}

export async function acknowledgeDrAlert(
  token: string,
  alertId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch(`/api/local-db/dr/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, error: 'Could not acknowledge alert.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error acknowledging alert.' };
  }
}

export async function requestSignedDownloadLink(
  token: string,
  body: {
    kind: 'snapshot' | 'export';
    snapshotId?: string;
    orgId?: string;
    branchIds?: string[];
    modules?: string[];
    includeRoles?: boolean;
    includePermissions?: boolean;
    format: 'json' | 'csv' | 'zip' | 'sqlite';
  },
): Promise<{ ok: boolean; url?: string; expiresAtMs?: number; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch('/api/local-db/dr/signed-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as {
      url?: string;
      expiresAtMs?: number;
      error?: string;
    };
    if (!res.ok || !json.url) {
      return { ok: false, error: json.error || 'Could not create signed download link.' };
    }
    return { ok: true, url: json.url, expiresAtMs: json.expiresAtMs };
  } catch {
    return { ok: false, error: 'Network error creating download link.' };
  }
}

export async function fetchLocalExportPayload(
  token: string,
  options: Omit<BackupExportOptions, 'format'>,
): Promise<{ ok: boolean; payload?: Record<string, unknown>; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  const params = buildExportParams({ ...options, format: 'json' });
  try {
    const res = await fetch(`/api/local-db/export?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'Could not generate backup data.' };
    }
    const payload = (await res.json()) as Record<string, unknown>;
    return { ok: true, payload };
  } catch {
    return { ok: false, error: 'Network error fetching backup data.' };
  }
}

export async function downloadLocalExport(
  token: string,
  options: BackupExportOptions,
): Promise<BackupDownloadResult> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  const params = buildExportParams(options);
  const dateSlug = new Date().toISOString().slice(0, 10);
  const fallbackName =
    options.format === 'zip'
      ? `fyntric-bundle-${dateSlug}.zip`
      : options.format === 'csv'
        ? `fyntric-csv-${dateSlug}.zip`
        : `fyntric-backup-${dateSlug}.json`;
  try {
    const res = await fetch(`/api/local-db/export?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'Export download failed.' };
    }
    const blob = await res.blob();
    const filename = parseFilenameFromHeader(res.headers.get('Content-Disposition'), fallbackName);
    return { ok: true, blob, filename };
  } catch {
    return { ok: false, error: 'Network error downloading backup export.' };
  }
}

export async function downloadRawSqliteBackup(token: string): Promise<BackupDownloadResult> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  const dateSlug = new Date().toISOString().slice(0, 10);
  try {
    const res = await fetch('/api/local-db/export/sqlite', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'SQLite snapshot download failed.' };
    }
    const blob = await res.blob();
    const filename = parseFilenameFromHeader(
      res.headers.get('Content-Disposition'),
      `fyntric-${dateSlug}.sqlite`,
    );
    return { ok: true, blob, filename };
  } catch {
    return { ok: false, error: 'Network error downloading SQLite database.' };
  }
}

export async function listLocalSnapshots(
  token: string,
  orgId = 'all',
): Promise<{
  ok: boolean;
  snapshots: BackupSnapshotMeta[];
  availableModules: BackupModuleKey[];
  policy?: RetentionPolicy;
  error?: string;
}> {
  if (!token) return { ok: false, snapshots: [], availableModules: [], error: 'Authentication required.' };
  try {
    const res = await fetch(`/api/local-db/snapshots?orgId=${encodeURIComponent(orgId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        snapshots: [],
        availableModules: [],
        error: errJson.error || 'Could not load backup history.',
      };
    }
    const json = (await res.json()) as {
      snapshots?: BackupSnapshotMeta[];
      availableModules?: BackupModuleKey[];
      policy?: RetentionPolicy;
    };
    return {
      ok: true,
      snapshots: json.snapshots ?? [],
      availableModules: json.availableModules ?? [],
      policy: json.policy,
    };
  } catch {
    return { ok: false, snapshots: [], availableModules: [], error: 'Network error loading snapshots.' };
  }
}

export async function createLocalSnapshot(
  token: string,
  options: {
    label?: string;
    orgId?: string;
    branchIds?: string[];
    modules?: string[];
    includeRoles?: boolean;
    includePermissions?: boolean;
  },
): Promise<{ ok: boolean; snapshot?: BackupSnapshotMeta; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch('/api/local-db/snapshots', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(options),
    });
    const json = (await res.json().catch(() => ({}))) as {
      snapshot?: BackupSnapshotMeta;
      error?: string;
    };
    if (!res.ok || !json.snapshot) {
      return { ok: false, error: json.error || 'Could not create backup snapshot.' };
    }
    return { ok: true, snapshot: json.snapshot };
  } catch {
    return { ok: false, error: 'Network error creating snapshot.' };
  }
}

export async function verifySingleSnapshot(
  token: string,
  snapshotId: string,
): Promise<{ ok: boolean; status: string; recordCount?: number; error?: string }> {
  if (!token) return { ok: false, status: 'unauthorized', error: 'Authentication required.' };
  try {
    const res = await fetch(`/api/local-db/snapshots/${encodeURIComponent(snapshotId)}/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: string;
      recordCount?: number;
      error?: string;
    };
    return {
      ok: Boolean(json.ok),
      status: json.status || 'corrupted',
      recordCount: json.recordCount,
      error: json.error,
    };
  } catch {
    return { ok: false, status: 'error', error: 'Network error verifying snapshot.' };
  }
}

export async function verifyAllLocalSnapshots(
  token: string,
  orgId = 'all',
): Promise<{ ok: boolean; total: number; verified: number; corrupted: number; error?: string }> {
  if (!token) return { ok: false, total: 0, verified: 0, corrupted: 0, error: 'Authentication required.' };
  try {
    const res = await fetch('/api/local-db/snapshots/verify-all', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ orgId }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      total?: number;
      verified?: number;
      corrupted?: number;
      error?: string;
    };
    if (!res.ok) return { ok: false, total: 0, verified: 0, corrupted: 0, error: json.error };
    return {
      ok: true,
      total: Number(json.total) || 0,
      verified: Number(json.verified) || 0,
      corrupted: Number(json.corrupted) || 0,
    };
  } catch {
    return { ok: false, total: 0, verified: 0, corrupted: 0, error: 'Network error verifying snapshots.' };
  }
}

export async function getSnapshotPayloadForRestore(
  token: string,
  snapshotId: string,
  targetOrgId = 'all',
): Promise<{
  ok: boolean;
  snapshot?: BackupSnapshotMeta;
  preview?: RestorePreviewSummary;
  payload?: Record<string, unknown>;
  error?: string;
}> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch(
      `/api/local-db/snapshots/${encodeURIComponent(snapshotId)}/payload?targetOrgId=${encodeURIComponent(targetOrgId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const json = (await res.json().catch(() => ({}))) as {
      snapshot?: BackupSnapshotMeta;
      preview?: RestorePreviewSummary;
      payload?: Record<string, unknown>;
      error?: string;
    };
    if (!res.ok || !json.preview || !json.payload) {
      return { ok: false, error: json.error || 'Could not load snapshot payload.' };
    }
    return { ok: true, snapshot: json.snapshot, preview: json.preview, payload: json.payload };
  } catch {
    return { ok: false, error: 'Network error loading snapshot.' };
  }
}

export async function downloadSnapshotFile(
  token: string,
  snapshotId: string,
  format: 'json' | 'csv' | 'zip',
): Promise<BackupDownloadResult> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  const fallback =
    format === 'zip'
      ? `${snapshotId}.zip`
      : format === 'csv'
        ? `${snapshotId}-csv.zip`
        : `${snapshotId}.json`;
  try {
    const res = await fetch(
      `/api/local-db/snapshots/${encodeURIComponent(snapshotId)}/download?format=${encodeURIComponent(format)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'Snapshot download failed.' };
    }
    const blob = await res.blob();
    const filename = parseFilenameFromHeader(res.headers.get('Content-Disposition'), fallback);
    return { ok: true, blob, filename };
  } catch {
    return { ok: false, error: 'Network error downloading snapshot.' };
  }
}

export async function deleteLocalSnapshot(
  token: string,
  snapshotId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch(`/api/local-db/snapshots/${encodeURIComponent(snapshotId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || 'Could not delete snapshot.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error deleting snapshot.' };
  }
}

export async function previewLocalRestore(
  token: string,
  input: unknown,
  options?: { targetOrgId?: string; branchIds?: string[]; mode?: 'merge' | 'replace' },
): Promise<{ ok: boolean; preview?: RestorePreviewSummary; error?: string }> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const body = options
      ? { payload: input, targetOrgId: options.targetOrgId, branchIds: options.branchIds, mode: options.mode }
      : input;
    const res = await fetch('/api/local-db/restore/preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as {
      preview?: RestorePreviewSummary;
      error?: string;
    };
    if (!res.ok || !json.preview) {
      return { ok: false, error: json.error || 'Could not validate backup file.' };
    }
    return { ok: true, preview: json.preview };
  } catch {
    return { ok: false, error: 'Network error validating backup file.' };
  }
}

export interface RestoreRequestOptions {
  payload: unknown;
  sourceLabel?: string;
  sourceSnapshotId?: string | null;
  targetOrgId?: string;
  branchIds?: string[];
  modules?: string[];
  mode?: 'merge' | 'replace';
  restoreRoles?: boolean;
  restorePermissions?: boolean;
}

export async function restoreLocalDbBackup(
  token: string,
  payloadOrOptions: unknown | RestoreRequestOptions,
): Promise<{
  ok: boolean;
  verified?: boolean;
  status?: 'verified' | 'rolled_back' | 'failed';
  safetySnapshotId?: string | null;
  restoreHistoryId?: string;
  mode?: 'merge' | 'replace';
  inserted?: number;
  updated?: number;
  deleted?: number;
  restoredCounts?: Record<string, number>;
  rolesRestored?: number;
  error?: string;
}> {
  if (!token) return { ok: false, error: 'Authentication required.' };
  try {
    const res = await fetch('/api/local-db/restore', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payloadOrOptions),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      verified?: boolean;
      status?: 'verified' | 'rolled_back' | 'failed';
      safetySnapshotId?: string | null;
      restoreHistoryId?: string;
      mode?: 'merge' | 'replace';
      inserted?: number;
      updated?: number;
      deleted?: number;
      restoredCounts?: Record<string, number>;
      rolesRestored?: number;
      error?: string;
    };
    if (!res.ok || !json.verified) {
      return {
        ok: false,
        verified: false,
        status: json.status || 'failed',
        safetySnapshotId: json.safetySnapshotId,
        error: json.error || 'Backup restore could not be verified.',
      };
    }
    return {
      ok: true,
      verified: true,
      status: json.status,
      safetySnapshotId: json.safetySnapshotId,
      restoreHistoryId: json.restoreHistoryId,
      mode: json.mode,
      inserted: json.inserted,
      updated: json.updated,
      deleted: json.deleted,
      restoredCounts: json.restoredCounts,
      rolesRestored: json.rolesRestored,
    };
  } catch {
    return { ok: false, error: 'Network error restoring backup.' };
  }
}



